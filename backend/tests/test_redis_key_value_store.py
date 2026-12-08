import base64
import unittest
from unittest.mock import patch

from pydantic import ValidationError
from redis.exceptions import (
    AuthenticationError,
    ConnectionError as RedisConnectionError,
    ResponseError,
    TimeoutError as RedisTimeoutError,
)

from schemas.key_value_store import KeyValueOperationOptions, RedisInstanceSettings
from services.key_value_store import (
    KeyValueStoreError,
    KeyValueStoreKind,
    key_value_store_registry,
)
from services.redis_key_value_store import (
    RedisKeyValueStoreAdapter,
    RedisScanCursorStore,
)


class FakeRedis:
    def __init__(self):
        self.values = {}
        self.expiries = {}
        self.set_calls = []
        self.scans = []
        self.scan_calls = []
        self.closed = False

    async def get(self, key):
        return self.values.get(key)

    async def set(self, key, value, **kwargs):
        self.values[key] = value
        self.set_calls.append((key, value, kwargs))
        if "ex" in kwargs:
            self.expiries[key] = kwargs["ex"]
        else:
            self.expiries.pop(key, None)
        return True

    async def delete(self, key):
        return int(self.values.pop(key, None) is not None)

    async def exists(self, key):
        return int(key in self.values)

    async def ping(self):
        return True

    async def scan(self, cursor, match, count):
        self.scan_calls.append((cursor, match, count))
        return self.scans.pop(0)

    async def aclose(self):
        self.closed = True


def redis_settings(**overrides):
    values = {
        "host": "127.0.0.1",
        "tls": False,
        "allowInsecureLoopback": True,
    }
    values.update(overrides)
    return RedisInstanceSettings.model_validate(values)


class RedisKeyValueStoreTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.client = FakeRedis()
        self.cursor_store = RedisScanCursorStore()
        self.adapter = RedisKeyValueStoreAdapter(
            redis_settings(), client=self.client, cursor_store=self.cursor_store
        )

    async def test_native_capabilities_and_registry_registration(self):
        capabilities = key_value_store_registry.capabilities_for(
            "redis", KeyValueStoreKind.KV, redis_settings()
        )
        self.assertTrue(key_value_store_registry.is_supported("redis"))
        self.assertTrue(capabilities.get)
        self.assertTrue(capabilities.set)
        self.assertTrue(capabilities.delete)
        self.assertTrue(capabilities.exists)
        self.assertTrue(capabilities.list)
        self.assertTrue(capabilities.health)
        self.assertTrue(capabilities.binary_values)
        self.assertTrue(capabilities.ttl)
        self.assertFalse(capabilities.conditional_write)

    async def test_registry_constructs_the_fixed_redis_adapter(self):
        from services.key_value_store import KeyValueStoreRegistry

        registry = KeyValueStoreRegistry()
        fake_client = FakeRedis()
        with (
            patch("services.key_value_store.validate_provider_network"),
            patch("services.redis_key_value_store.Redis", return_value=fake_client),
        ):
            adapter = await registry.create_adapter(
                "redis", redis_settings(), "private-password", "instance-id"
            )
        self.assertIsInstance(adapter, RedisKeyValueStoreAdapter)
        self.assertIs(adapter.client, fake_client)
        self.assertIn("instance-id", registry._instance_limits)
        await adapter.aclose()
        await registry.close()

    async def test_string_crud_utf8_base64_and_missing_key(self):
        utf8 = KeyValueOperationOptions(encoding="utf8")
        binary = KeyValueOperationOptions(encoding="base64")

        written = await self.adapter.set("app/name", "Grüße", utf8)
        read = await self.adapter.get("app/name", utf8)
        self.assertTrue(written.found)
        self.assertEqual(read.value, "Grüße")
        self.assertEqual((await self.adapter.exists("app/name", utf8)).exists, True)
        self.assertTrue((await self.adapter.delete("app/name", utf8)).deleted)
        self.assertFalse((await self.adapter.get("app/name", utf8)).found)

        payload = b"\x00\xffRedis"
        await self.adapter.set("app/binary", base64.b64encode(payload).decode(), binary)
        self.assertEqual(
            (await self.adapter.get("app/binary", binary)).value,
            base64.b64encode(payload).decode(),
        )

    async def test_set_uses_native_expiration_and_clears_previous_expiry_when_omitted(
        self,
    ):
        ttl = KeyValueOperationOptions(ttlSeconds=60)
        await self.adapter.set("app/ephemeral", "temporary", ttl)
        self.assertEqual(
            self.client.set_calls[-1],
            ("app/ephemeral", b"temporary", {"ex": 60}),
        )
        self.assertEqual(self.client.expiries["app/ephemeral"], 60)

        await self.adapter.set(
            "app/ephemeral", "persistent", KeyValueOperationOptions()
        )
        self.assertEqual(
            self.client.set_calls[-1],
            ("app/ephemeral", b"persistent", {}),
        )
        self.assertNotIn("app/ephemeral", self.client.expiries)

    async def test_scan_pages_preserve_overflow_and_bind_cursors_to_scope(self):
        self.client.scans = [
            (5, [b"root/app/a", b"root/app/b", b"root/app/c"]),
            (0, [b"root/app/d"]),
        ]
        first = await self.adapter.list(
            "root/app/", None, 2, scope_prefix="root/", cursor_scope="u:i:p:root/app/"
        )
        self.assertEqual(first.keys, ["app/a", "app/b"])
        self.assertIsNotNone(first.next_cursor)
        self.assertEqual(self.client.scan_calls[0], (0, b"root/app/*", 2))

        second = await self.adapter.list(
            "root/app/",
            first.next_cursor,
            2,
            scope_prefix="root/",
            cursor_scope="u:i:p:root/app/",
        )
        self.assertEqual(second.keys, ["app/c", "app/d"])
        self.assertIsNone(second.next_cursor)
        self.assertEqual(len(self.cursor_store._states), 0)

    async def test_scan_escapes_glob_characters_and_filters_out_of_scope_keys(self):
        self.client.scans = [
            (0, [b"root/app[1]?/key", b"root/app1x/key", b"other/app[1]?/secret"])
        ]
        result = await self.adapter.list(
            "root/app[1]?/",
            None,
            10,
            scope_prefix="root/",
            cursor_scope="u:i:p:root/app[1]?/",
        )
        self.assertEqual(result.keys, ["app[1]?/key"])
        self.assertEqual(self.client.scan_calls[0][1], b"root/app\\[1\\]\\?/*")

    async def test_scan_requires_prefix_and_rejects_reused_cursor_in_another_scope(
        self,
    ):
        with self.assertRaises(KeyValueStoreError):
            await self.adapter.list("", None, 10, scope_prefix="", cursor_scope="root")
        self.client.scans = [(2, [b"root/a", b"root/b"])]
        first = await self.adapter.list(
            "root/", None, 1, scope_prefix="", cursor_scope="user-a"
        )
        with self.assertRaisesRegex(KeyValueStoreError, "invalid or expired"):
            await self.adapter.list(
                "root/", first.next_cursor, 1, scope_prefix="", cursor_scope="user-b"
            )

    async def test_scan_stops_after_bounded_batches_without_losing_cursor(self):
        self.client.scans = [(index + 1, []) for index in range(20)]
        result = await self.adapter.list(
            "root/", None, 10, scope_prefix="", cursor_scope="bounded"
        )
        self.assertEqual(result.keys, [])
        self.assertIsNotNone(result.next_cursor)
        self.assertEqual(len(self.client.scan_calls), 16)

    async def test_scan_overflow_buffer_is_bounded(self):
        self.client.scans = [
            (2, [f"root/k{index}".encode() for index in range(10_002)])
        ]
        with self.assertRaisesRegex(KeyValueStoreError, "configured limit"):
            await self.adapter.list(
                "root/", None, 1, scope_prefix="", cursor_scope="large"
            )

    async def test_tls_and_auth_settings_disable_retries_and_verify_certificates(self):
        with patch("services.redis_key_value_store.Redis") as redis_client:
            RedisKeyValueStoreAdapter(
                redis_settings(host="192.0.2.1", tls=True, allowInsecureLoopback=False),
                "redis-secret",
            )
        kwargs = redis_client.call_args.kwargs
        self.assertEqual(kwargs["password"], "redis-secret")
        self.assertTrue(kwargs["ssl"])
        self.assertEqual(kwargs["ssl_cert_reqs"], "required")
        self.assertTrue(kwargs["ssl_check_hostname"])
        self.assertFalse(kwargs["retry_on_timeout"])
        self.assertEqual(kwargs["retry"]._retries, 0)

    async def test_timeout_and_authentication_failures_are_sanitized(self):
        async def timeout(_key):
            raise TimeoutError("redis://secret-password@host")

        self.client.get = timeout
        with self.assertRaisesRegex(KeyValueStoreError, "timed out") as raised:
            await self.adapter.get("app/key", KeyValueOperationOptions())
        self.assertNotIn("secret-password", str(raised.exception))

        async def redis_timeout():
            raise RedisTimeoutError("secret-password")

        self.client.ping = redis_timeout
        with self.assertRaisesRegex(KeyValueStoreError, "timed out") as raised:
            await self.adapter.health()
        self.assertNotIn("secret-password", str(raised.exception))

        async def authentication_error():
            raise AuthenticationError("secret-password")

        self.client.ping = authentication_error
        with self.assertRaisesRegex(KeyValueStoreError, "denied") as raised:
            await self.adapter.health()
        self.assertNotIn("secret-password", str(raised.exception))

    async def test_connection_and_provider_errors_are_redacted(self):
        secret = "redis://user:private-password@private-host"

        async def unavailable(*_args, **_kwargs):
            raise RedisConnectionError(secret)

        self.client.get = unavailable
        with self.assertRaisesRegex(
            KeyValueStoreError, "provider is unavailable"
        ) as raised:
            await self.adapter.get("app/key", KeyValueOperationOptions())
        self.assertNotIn(secret, str(raised.exception))

        async def rejected(*_args, **_kwargs):
            raise ResponseError(f"ERR private provider response: {secret}")

        self.client.set = rejected
        with self.assertRaisesRegex(KeyValueStoreError, "provider rejected") as raised:
            await self.adapter.set("app/key", "value", KeyValueOperationOptions())
        self.assertNotIn(secret, str(raised.exception))

    async def test_adapter_closes_client(self):
        await self.adapter.aclose()
        self.assertTrue(self.client.closed)

    async def test_invalid_redis_configuration_is_rejected(self):
        with self.assertRaises(ValidationError):
            redis_settings(host="redis.internal")


if __name__ == "__main__":
    unittest.main()
