import asyncio
import json
import socket
import unittest
from datetime import datetime, timedelta
from uuid import uuid4
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException, WebSocketDisconnect
from websockets.asyncio.server import serve

from schemas.request_execute import RequestExecuteDTO
from services.request_execution_service import RequestExecutionService
from services.websocket_request_service import (
    is_allowed_origin,
    open_upstream,
    relay_messages,
    resolve_websocket_target,
    websocket_headers,
)
from models.request import Request
from router.websocket_request import request_websocket


class _FakeClient:
    def __init__(self, message="hello"):
        self.events = []
        self.message_sent = asyncio.Event()
        self.received = False
        self.message = message

    async def send_json(self, event):
        self.events.append(event)
        if event.get("type") == "message":
            self.message_sent.set()

    async def receive_text(self):
        if not self.received:
            self.received = True
            return json.dumps({"type": "send", "message": self.message})
        await self.message_sent.wait()
        raise WebSocketDisconnect(code=1000)


class _FakeUpstream:
    def __init__(self):
        self.sent = []
        self.closed = False
        self.close_code = 1000
        self.close_reason = ""
        self.message_ready = asyncio.Event()

    async def send(self, message):
        self.sent.append(message)
        self.message_ready.set()

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self.message_ready.is_set():
            self.message_ready.clear()
            return "echo: hello"
        await self.message_ready.wait()
        self.message_ready.clear()
        return "echo: hello"

    async def close(self):
        self.closed = True


class _DisconnectingClient:
    def __init__(self):
        self.events = []

    async def send_json(self, event):
        self.events.append(event)

    async def receive_text(self):
        raise WebSocketDisconnect(code=1000)


class _WaitingUpstream(_FakeUpstream):
    async def __anext__(self):
        await asyncio.Event().wait()


class TestWebSocketRequestService(unittest.IsolatedAsyncioTestCase):
    def test_origin_requires_exact_configured_match(self):
        self.assertTrue(is_allowed_origin("http://localhost:4200/", ["http://localhost:4200"]))
        self.assertFalse(is_allowed_origin(None, ["http://localhost:4200"]))
        self.assertFalse(is_allowed_origin("https://attacker.example", ["http://localhost:4200"]))

    def test_origin_allows_configured_public_host_and_exact_additional_origins(self):
        public_host = "http://localhost:5000/app/"
        allowed_origins = ["http://localhost:4200"]

        self.assertTrue(is_allowed_origin("http://localhost:5000", allowed_origins, public_host))
        self.assertTrue(is_allowed_origin("http://localhost:4200", allowed_origins, public_host))
        self.assertFalse(is_allowed_origin("http://localhost:5001", allowed_origins, public_host))
        self.assertFalse(is_allowed_origin("https://localhost:5000", allowed_origins, public_host))
        self.assertFalse(is_allowed_origin("http://attacker.example", allowed_origins, public_host))
        self.assertFalse(is_allowed_origin("http://localhost:5000.evil.example", allowed_origins, public_host))

    def test_handshake_headers_filter_protocol_and_line_break_headers(self):
        headers = websocket_headers([
            {"key": "Authorization", "value": "Bearer token"},
            {"key": "Connection", "value": "keep-alive"},
            {"key": "X-Bad\r\nInjected", "value": "no"},
            {"key": "X-Feature", "value": "yes", "disabled": True},
        ])
        self.assertEqual(headers, {"Authorization": "Bearer token"})

    async def test_target_resolution_pins_public_dns_and_rejects_private_addresses(self):
        public_loop = AsyncMock()
        public_loop.getaddrinfo.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
        ]
        with patch("services.websocket_request_service.asyncio.get_running_loop", return_value=public_loop):
            resolved = await resolve_websocket_target("wss://socket.example.test/events", [])
        self.assertEqual(resolved, ("wss://socket.example.test/events", ["8.8.8.8"], 443))

        private_loop = AsyncMock()
        private_loop.getaddrinfo.return_value = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80)),
        ]
        with patch("services.websocket_request_service.asyncio.get_running_loop", return_value=private_loop):
            with self.assertRaisesRegex(ValueError, "Private and local"):
                await resolve_websocket_target("ws://internal.example.test/socket", [])
            self.assertEqual(
                await resolve_websocket_target("ws://localhost/socket", ["localhost"]),
                ("ws://localhost/socket", ["127.0.0.1"], 80),
            )

    async def test_target_resolution_uses_english_validation_errors(self):
        with self.assertRaisesRegex(ValueError, "Please enter a valid ws:// or wss:// URL"):
            await resolve_websocket_target("https://socket.example.test", [])

    async def test_relay_sends_text_receives_echo_and_closes_upstream(self):
        client = _FakeClient()
        upstream = _FakeUpstream()

        await relay_messages(client, upstream)

        self.assertEqual(upstream.sent, ["hello"])
        self.assertIn({"type": "connected"}, client.events)
        self.assertIn({"type": "message", "message": "echo: hello"}, client.events)
        self.assertTrue(upstream.closed)

    async def test_relay_resolves_message_variables_without_echoing_resolved_values(self):
        client = _FakeClient("${env.TOKEN}")
        upstream = _FakeUpstream()
        resolver = AsyncMock(return_value="secret-token")

        await relay_messages(client, upstream, resolver)

        self.assertEqual(upstream.sent, ["secret-token"])
        self.assertNotIn("secret-token", [event.get("message") for event in client.events])

    async def test_upstream_connects_to_the_pinned_ip_and_echoes_text(self):
        async def echo(connection):
            async for message in connection:
                await connection.send(f"echo: {message}")

        async with serve(echo, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            upstream = await open_upstream(f"ws://127.0.0.1:{port}/socket", "127.0.0.1", port, {})
            try:
                await upstream.send("hello")
                self.assertEqual(await upstream.recv(), "echo: hello")
            finally:
                await upstream.close()

    async def test_relay_cancels_the_other_side_after_browser_disconnect(self):
        client = _DisconnectingClient()
        upstream = _WaitingUpstream()

        await asyncio.wait_for(relay_messages(client, upstream), timeout=1)

        self.assertTrue(upstream.closed)

    async def test_http_endpoint_refuses_websocket_request(self):
        request_id = uuid4()
        request = Request(id=request_id, request_type="websocket", folder_id=uuid4())
        db = AsyncMock()
        db.get.return_value = request

        with self.assertRaises(HTTPException) as error:
            await RequestExecutionService.execute_request(
                RequestExecuteDTO(id=request_id, url="wss://socket.example.test"),
                db,
                uuid4(),
            )

        self.assertEqual(error.exception.status_code, 400)
        db.execute.assert_not_awaited()

    async def test_websocket_handshake_rejects_missing_folder_write_permission(self):
        user_id = uuid4()
        request_id = uuid4()
        request = Request(
            id=request_id,
            request_type="websocket",
            folder_id=uuid4(),
            url="wss://socket.example.test",
        )
        session = MagicMock(user_id=user_id, expires_at=datetime.now() + timedelta(minutes=5))
        db = AsyncMock()
        db.get.side_effect = [session, request]

        class FakeDbContext:
            async def __aenter__(self):
                return db

            async def __aexit__(self, *_args):
                return None

        websocket = MagicMock()
        websocket.headers.get.return_value = "http://localhost:5000"
        websocket.cookies.get.return_value = "session-id"
        websocket.close = AsyncMock()
        websocket.accept = AsyncMock()

        with (
            patch("router.websocket_request.async_session_factory", return_value=FakeDbContext()),
            patch("router.websocket_request.config.host", "http://localhost:5000"),
            patch("router.websocket_request.ensure_fresh_token", new_callable=AsyncMock),
            patch("router.websocket_request.is_allowed_origin", wraps=is_allowed_origin) as origin_check,
            patch(
                "router.websocket_request.require_folder_access",
                new_callable=AsyncMock,
                side_effect=HTTPException(status_code=403),
            ) as require_access,
            patch("router.websocket_request.open_upstream", new_callable=AsyncMock) as open_socket,
        ):
            await request_websocket(websocket, request_id)

        require_access.assert_awaited_once_with(request.folder_id, user_id, db, write=True)
        self.assertEqual(origin_check.call_args.args[0], "http://localhost:5000")
        self.assertEqual(origin_check.call_args.args[2], "http://localhost:5000")
        websocket.accept.assert_not_awaited()
        websocket.close.assert_awaited_once_with(code=1008)
        open_socket.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()