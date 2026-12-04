import asyncio
import json
import unittest
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from fastapi import FastAPI, HTTPException
from starlette.requests import ClientDisconnect

from models.collection_environment import CollectionEnvironment
from models.db import get_db
from models.request import Request
from router.request import RequestStreamingResponse, router
from schemas.request_execute import RequestExecuteDTO
from services.request_execution_service import RequestExecutionService
from utils.current_user import get_current_user


class UpstreamStream(httpx.AsyncByteStream):
    def __init__(self, chunks, gate=None, error=None):
        self.chunks = chunks
        self.gate = gate
        self.error = error
        self.closed = False

    async def __aiter__(self):
        for index, chunk in enumerate(self.chunks):
            if index and self.gate:
                await self.gate.wait()
            yield chunk
        if self.error:
            raise self.error

    async def aclose(self):
        self.closed = True


class UpstreamTransport(httpx.AsyncBaseTransport):
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.requests = []
        self.closed = False

    async def handle_async_request(self, request):
        self.requests.append(request)
        if self.error:
            raise self.error
        return self.response

    async def aclose(self):
        self.closed = True


class TestRequestStream(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.user_id = uuid.uuid4()
        self.request = Request(id=uuid.uuid4(), folder_id=uuid.uuid4(), request_type="http")
        self.db = AsyncMock()
        self.db.get.return_value = self.request
        self.db.add = MagicMock()
        self.dto = RequestExecuteDTO(id=self.request.id, url="https://example.test/events")
        access = patch("services.request_execution_service.require_folder_access", new_callable=AsyncMock)
        self.require_access = access.start()
        self.addCleanup(access.stop)
        self.real_client = httpx.AsyncClient

    def use_transport(self, transport):
        client_patch = patch(
            "services.request_execution_service.httpx.AsyncClient",
            side_effect=lambda **kwargs: self.real_client(transport=transport, **kwargs),
        )
        client_patch.start()
        self.addCleanup(client_patch.stop)

    async def prepared(self):
        return await RequestExecutionService.prepare_stream(self.dto, self.db, self.user_id)

    async def test_sse_is_live_utf8_and_never_saved(self):
        gate = asyncio.Event()
        body = UpstreamStream([b"data: \xe2", b"\x82\xac\n\n", b"data: next\n\n"], gate)
        transport = UpstreamTransport(httpx.Response(
            201, headers={"Content-Type": "Text/Event-Stream; charset=UTF-8", "X-Test": "yes"}, stream=body,
        ))
        self.use_transport(transport)
        stream = await self.prepared()

        start = json.loads(await anext(stream))
        first = json.loads(await asyncio.wait_for(anext(stream), 1))
        self.assertEqual(start["type"], "start")
        self.assertEqual(start["status_code"], 201)
        self.assertEqual(start["headers"]["x-test"], "yes")
        self.assertEqual(first, {"type": "chunk", "data": "data: "})
        self.assertFalse(body.closed)
        gate.set()
        rest = [json.loads(line) async for line in stream]
        self.assertEqual(rest, [
            {"type": "chunk", "data": "€\n\n"},
            {"type": "chunk", "data": "data: next\n\n"},
            {"type": "end"},
        ])
        self.assertEqual(len(transport.requests), 1)
        self.assertTrue(body.closed)
        self.assertTrue(transport.closed)
        self.db.add.assert_not_called()
        self.db.commit.assert_awaited_once()
        self.assertEqual(self.request.url, self.dto.url)
        self.db.close.assert_awaited_once()

    async def test_normal_response_is_saved_and_returned_as_result(self):
        body = UpstreamStream([b'{"message":"ok"}'])
        transport = UpstreamTransport(httpx.Response(
            400, headers={"Content-Type": "application/json"}, stream=body,
        ))
        self.use_transport(transport)
        self.dto.method = "POST"
        self.dto.body = {"input": "value"}

        frames = [json.loads(line) async for line in await self.prepared()]
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0]["type"], "result")
        result = frames[0]["result"]
        self.assertEqual(result["status"], 400)
        self.assertFalse(result["ok"])
        self.assertEqual(result["body"], {"message": "ok"})
        self.assertEqual(result["request_data"]["body"], {"input": "value"})
        self.assertEqual(result["request_id"], str(self.request.id))
        self.assertEqual(json.loads(transport.requests[0].content), {"input": "value"})
        self.assertEqual(len(transport.requests), 1)
        self.db.add.assert_called_once()
        self.db.commit.assert_awaited_once()
        self.db.close.assert_not_awaited()
        self.assertTrue(body.closed)
        self.assertTrue(transport.closed)

    async def test_large_sse_chunk_is_split_into_bounded_frames(self):
        text = "data: " + "x" * 100000 + "\n\n"
        body = UpstreamStream([text.encode()])
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        self.use_transport(transport)
        frames = [json.loads(line) async for line in await self.prepared()]
        chunks = [item["data"] for item in frames if item["type"] == "chunk"]
        self.assertEqual("".join(chunks), text)
        self.assertGreater(len(chunks), 1)
        self.assertLessEqual(max(map(len, chunks)), 16 * 1024)

    async def test_normal_response_read_failure_is_saved_like_execute(self):
        body = UpstreamStream([], error=httpx.ReadError("broken"))
        transport = UpstreamTransport(httpx.Response(200, stream=body))
        self.use_transport(transport)
        frames = [json.loads(line) async for line in await self.prepared()]
        self.assertEqual(frames[0]["type"], "result")
        self.assertEqual(frames[0]["result"]["status"], 0)
        self.assertEqual(frames[0]["result"]["error"], {"type": "ReadError", "message": "broken"})
        self.db.commit.assert_awaited_once()
        self.assertTrue(body.closed)

    async def test_sse_read_error_emits_error_and_closes(self):
        body = UpstreamStream([b"data: one\n\n"], error=httpx.ReadError("broken"))
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        self.use_transport(transport)
        frames = [json.loads(line) async for line in await self.prepared()]
        self.assertEqual([frame["type"] for frame in frames], ["start", "chunk", "error"])
        self.assertEqual(frames[-1]["message"], "broken")
        self.db.add.assert_not_called()
        self.assertTrue(body.closed)
        self.assertTrue(transport.closed)

    async def test_connection_error_is_saved_in_history(self):
        transport = UpstreamTransport(error=httpx.ConnectError("connection failed"))
        self.use_transport(transport)
        frames = [json.loads(line) async for line in await self.prepared()]
        self.assertEqual(frames[0]["type"], "result")
        self.assertEqual(frames[0]["result"]["error"], {"type": "ConnectError", "message": "connection failed"})
        self.db.commit.assert_awaited_once()
        self.assertTrue(transport.closed)

    async def test_disconnect_while_sending_closes_upstream(self):
        body = UpstreamStream([b"data: one\n\n"])
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        self.use_transport(transport)
        response = RequestStreamingResponse(await self.prepared(), media_type="application/x-ndjson")
        sent = []

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body":
                raise OSError("client disconnected")

        with self.assertRaises(ClientDisconnect):
            await response({"type": "http", "asgi": {"spec_version": "2.4"}}, AsyncMock(), send)
        self.assertEqual(json.loads(sent[1]["body"])["type"], "start")
        self.assertTrue(body.closed)
        self.assertTrue(transport.closed)
        self.db.add.assert_not_called()

    async def test_cancellation_while_waiting_for_sse_closes_upstream(self):
        body = UpstreamStream([b"data: first\n\n", b"data: later\n\n"], asyncio.Event())
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        self.use_transport(transport)
        stream = await self.prepared()
        await anext(stream)
        await anext(stream)
        task = asyncio.create_task(anext(stream))
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(body.closed)
        self.assertTrue(transport.closed)

    async def test_live_delivery_over_real_http_connection(self):
        release = asyncio.Event()
        finished = asyncio.Event()
        received_first = asyncio.Event()
        requests = []
        sent = []

        async def upstream(reader, writer):
            try:
                requests.append(await reader.readuntil(b"\r\n\r\n"))
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
                             b"Transfer-Encoding: chunked\r\n\r\n"
                             b"b\r\ndata: one\n\n\r\n")
                await writer.drain()
                await release.wait()
                writer.write(b"b\r\ndata: two\n\n\r\n0\r\n\r\n")
                await writer.drain()
            finally:
                writer.close()
                await writer.wait_closed()
                finished.set()

        server = await asyncio.start_server(upstream, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        self.dto.url = f"http://127.0.0.1:{port}/events"
        response = RequestStreamingResponse(await self.prepared(), media_type="application/x-ndjson")

        async def send(message):
            if message["type"] == "http.response.body" and message.get("body"):
                data = json.loads(message["body"])
                sent.append(data)
                if data.get("data") == "data: one\n\n":
                    received_first.set()

        timeout_patch = patch("services.request_execution_service.STREAM_REQUEST_TIMEOUT", 0.1)
        timeout_patch.start()
        self.addCleanup(timeout_patch.stop)
        task = asyncio.create_task(response.stream_response(send))
        try:
            await asyncio.wait_for(received_first.wait(), 2)
            # An idle SSE connection must outlive the normal HTTP read timeout.
            await asyncio.sleep(0.25)
            self.assertFalse(task.done())
            self.assertEqual([frame["type"] for frame in sent], ["start", "chunk"])
            release.set()
            await asyncio.wait_for(task, 2)
            self.assertEqual(sent[2:], [{"type": "chunk", "data": "data: two\n\n"}, {"type": "end"}])
            self.assertEqual(len(requests), 1)
            self.db.add.assert_not_called()
        finally:
            release.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            server.close()
            await server.wait_closed()
            if requests:
                await asyncio.wait_for(finished.wait(), 2)

    async def test_normal_response_timeout_is_per_read_not_total_duration(self):
        finished = asyncio.Event()

        async def upstream(reader, writer):
            try:
                await reader.readuntil(b"\r\n\r\n")
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 3\r\n\r\n")
                await writer.drain()
                for chunk in (b"a", b"b", b"c"):
                    await asyncio.sleep(0.12)
                    writer.write(chunk)
                    await writer.drain()
            finally:
                writer.close()
                await writer.wait_closed()
                finished.set()

        server = await asyncio.start_server(upstream, "127.0.0.1", 0)
        self.dto.url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/normal"
        try:
            with patch("services.request_execution_service.STREAM_REQUEST_TIMEOUT", 0.3):
                frames = [json.loads(line) async for line in await self.prepared()]
            self.assertEqual(frames[0]["type"], "result")
            self.assertEqual(frames[0]["result"]["body"], "abc")
            self.assertGreaterEqual(frames[0]["result"]["duration_ms"], 300)
            self.db.commit.assert_awaited_once()
        finally:
            server.close()
            await server.wait_closed()
            await asyncio.wait_for(finished.wait(), 2)

    async def test_environment_resolves_url_headers_params_and_body(self):
        environment_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        environment = CollectionEnvironment(id=environment_id, collection_id=collection_id,
                                            user_id=self.user_id, variables={"HOST": "example.test", "TOKEN": "secret"})
        result = MagicMock()
        result.scalar_one_or_none.return_value = environment
        self.db.execute.return_value = result
        self.dto = RequestExecuteDTO(id=self.request.id, environment_id=environment_id,
                                     url="https://${env.HOST}/events", method="POST",
                                     headers={"Authorization": "Bearer ${env.TOKEN}"},
                                     query_params={"token": "${env.TOKEN}"}, body={"token": "${env.TOKEN}"})
        body = UpstreamStream([])
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        self.use_transport(transport)
        with patch("services.request_execution_service.get_collection_id_for_folder", new_callable=AsyncMock,
                   return_value=collection_id):
            frames = [json.loads(line) async for line in await self.prepared()]
        request = transport.requests[0]
        self.assertEqual(str(request.url), "https://example.test/events?token=secret")
        self.assertEqual(request.headers["authorization"], "Bearer secret")
        self.assertEqual(json.loads(request.content), {"token": "secret"})
        self.assertEqual([f["type"] for f in frames], ["start", "end"])
        self.assertIn(self.user_id, self.db.execute.call_args.args[0].compile().params.values())
        self.require_access.assert_awaited_once_with(self.request.folder_id, self.user_id, self.db, write=True)

    async def test_endpoint_auth_and_pre_stream_http_errors(self):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_db] = lambda: self.db
        async with self.real_client(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            unauthenticated = await client.post("/request/execute/stream", json={"url": "https://example.test"})
            self.assertEqual(unauthenticated.status_code, 401)
            app.dependency_overrides[get_current_user] = lambda: MagicMock(id=self.user_id)
            missing_id = await client.post("/request/execute/stream", json={"url": "https://example.test"})
            self.assertEqual(missing_id.status_code, 400)
            self.require_access.side_effect = HTTPException(403, "No workspace write access")
            denied = await client.post("/request/execute/stream", json={"id": str(self.request.id), "url": self.dto.url})
            self.assertEqual(denied.status_code, 403)
            self.assertEqual(denied.json()["detail"], "No workspace write access")
            self.db.add.assert_not_called()

    async def test_endpoint_response_media_type_and_frames(self):
        body = UpstreamStream([b"data: hello\n\n"])
        transport = UpstreamTransport(httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_db] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: MagicMock(id=self.user_id)
        async with self.real_client(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            self.use_transport(transport)
            response = await client.post("/request/execute/stream", json={"id": str(self.request.id), "url": self.dto.url})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "application/x-ndjson")
        self.assertEqual(response.headers["x-accel-buffering"], "no")
        self.assertEqual(response.headers["cache-control"], "no-cache, no-transform")
        self.assertEqual([json.loads(line)["type"] for line in response.text.splitlines()], ["start", "chunk", "end"])


if __name__ == "__main__":
    unittest.main()