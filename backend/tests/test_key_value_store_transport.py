import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from schemas.key_value_store import ConsulInstanceSettings
from services.key_value_store import (
    BoundedProviderTransport,
    KeyValueStoreError,
    KeyValueStoreRegistry,
    execute_provider_operation,
    sanitize_provider_error,
)


class TrackingStream(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class StaticTransport(httpx.AsyncBaseTransport):
    def __init__(self, response):
        self.response = response
        self.closed = False

    async def handle_async_request(self, request):
        return self.response

    async def aclose(self):
        self.closed = True


class KeyValueStoreTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_response_body_is_bounded_without_content_length(self):
        stream = TrackingStream([b"x" * 8, b"y" * 8])
        response = httpx.Response(200, stream=stream)
        bounded = BoundedProviderTransport(StaticTransport(response), max_bytes=10)

        result = await bounded.handle_async_request(
            httpx.Request("GET", "https://192.0.2.10/kv")
        )

        self.assertEqual(result.status_code, 502)
        self.assertEqual(result.content, b"")
        self.assertTrue(stream.closed)

    async def test_cancelled_response_read_closes_provider_stream(self):
        class SlowStream(TrackingStream):
            async def __aiter__(self):
                yield b"partial"
                await asyncio.sleep(10)

        stream = SlowStream([])
        response = httpx.Response(200, stream=stream)
        bounded = BoundedProviderTransport(StaticTransport(response), max_bytes=100)

        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(
                bounded.handle_async_request(
                    httpx.Request("GET", "https://192.0.2.10/kv")
                ),
                timeout=0.001,
            )

        self.assertTrue(stream.closed)

    async def test_compressed_provider_responses_are_rejected_without_decoding(self):
        stream = TrackingStream([b"compressed-private-provider-payload"])
        response = httpx.Response(
            200,
            headers={"Content-Encoding": "gzip"},
            stream=stream,
        )
        bounded = BoundedProviderTransport(StaticTransport(response), max_bytes=100)

        result = await bounded.handle_async_request(
            httpx.Request("GET", "https://192.0.2.10/kv")
        )

        self.assertEqual(result.status_code, 502)
        self.assertEqual(result.content, b"")
        self.assertTrue(stream.closed)

    async def test_transport_requests_identity_encoding_and_does_not_retry(self):
        requests = []

        async def handler(request):
            requests.append(request)
            return httpx.Response(503, content=b"provider detail")

        transport = BoundedProviderTransport(httpx.MockTransport(handler))
        async with httpx.AsyncClient(transport=transport) as client:
            response = await client.get("https://192.0.2.10/kv")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].headers["accept-encoding"], "identity")

    async def test_operation_deadline_includes_wait_and_hides_timeout_details(self):
        limiter = asyncio.Semaphore(0)

        async def operation():
            async with limiter:
                raise RuntimeError("credential=value")

        with self.assertRaises(KeyValueStoreError) as error:
            await execute_provider_operation(operation(), timeout_seconds=0.001)

        self.assertEqual(error.exception.code, "timeout")
        self.assertNotIn("credential", str(error.exception))

    async def test_provider_errors_are_normalized_and_unknown_details_redacted(self):
        known = sanitize_provider_error(
            KeyValueStoreError("conflict", "token=private response body", 409)
        )
        unknown = sanitize_provider_error(
            KeyValueStoreError("future_provider_error", "secret=value", 500)
        )

        self.assertEqual(known.code, "conflict")
        self.assertEqual(known.status_code, 409)
        self.assertNotIn("private", known.message)
        self.assertEqual(unknown.code, "provider_unavailable")
        self.assertEqual(unknown.status_code, 502)
        self.assertNotIn("secret", unknown.message)

        invalid_write = sanitize_provider_error(
            KeyValueStoreError("invalid_request", "private value", 413)
        )
        oversized_response = sanitize_provider_error(
            KeyValueStoreError("value_too_large", "private value", 502)
        )
        self.assertEqual(invalid_write.status_code, 413)
        self.assertEqual(oversized_response.code, "provider_response_too_large")

    async def test_unexpected_adapter_exception_is_normalized_without_details(self):
        async def operation():
            raise RuntimeError("token=private-token response=private-body")

        with self.assertRaises(KeyValueStoreError) as error:
            await execute_provider_operation(operation(), timeout_seconds=1)

        self.assertEqual(error.exception.code, "provider_unavailable")
        self.assertNotIn("private", str(error.exception))

    async def test_registry_reuses_per_instance_limit_and_closes_transport(self):
        registry = KeyValueStoreRegistry()
        settings = ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501")
        with patch("services.key_value_store.validate_provider_network"):
            first = await registry.create_adapter(
                "consul", settings, token=None, connection_key="store-1"
            )
            second = await registry.create_adapter(
                "consul", settings, token=None, connection_key="store-1"
            )

        self.assertIs(first.limiter, second.limiter)
        self.assertEqual(first.limiter._value, 10)
        client = registry._client
        transport = client._transport
        self.assertIsInstance(transport, BoundedProviderTransport)
        inner_transport = transport.inner
        self.assertEqual(inner_transport._pool._max_connections, 100)
        self.assertEqual(inner_transport._pool._max_keepalive_connections, 20)
        with patch.object(
            inner_transport, "aclose", new=AsyncMock(wraps=inner_transport.aclose)
        ) as close_transport:
            await registry.close()

        self.assertTrue(client.is_closed)
        close_transport.assert_awaited_once()
        self.assertEqual(registry._instance_limits, {})


if __name__ == "__main__":
    unittest.main()
