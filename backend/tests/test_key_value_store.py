import base64
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import HTTPException

from config import config
from models import KeyValueStoreInstance, KeyValueStorePathSelection
from router.kv import execute_store_operation, list_store_providers
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueEncoding,
    KeyValueOperation,
    KeyValueOperationOptions,
    KeyValueOperationRequest,
    KeyValueOperationResult,
    KeyValuePath,
    KeyValueStoreKind,
    RedisInstanceSettings,
    VaultInstanceSettings,
)
from services.consul_key_value_store import ConsulKeyValueStoreAdapter
from services.key_value_store import (
    KeyValueStoreError,
    KeyValueStoreRegistry,
    decrypt_credential,
    encrypt_credential,
    key_value_store_registry,
    operation_permissions,
    resolve_scoped_key,
    validate_provider_network,
)


class KeyValueStoreSecurityTests(unittest.TestCase):
    def test_credentials_are_encrypted_and_require_server_key(self):
        with patch.object(config, "key_value_store_encryption_key", None):
            with self.assertRaises(KeyValueStoreError):
                encrypt_credential("private-token")

        with patch.object(
            config, "key_value_store_encryption_key", "server-secret-key" * 3
        ):
            encrypted = encrypt_credential("private-token")
            self.assertNotIn("private-token", encrypted)
            self.assertEqual(decrypt_credential(encrypted), "private-token")

    def test_provider_network_is_checked_against_server_policy(self):
        settings = ConsulInstanceSettings(baseUrl="https://10.2.3.4:8501")
        with patch.object(config, "key_value_store_allowed_networks", ["10.0.0.0/8"]):
            validate_provider_network(settings)

        with patch.object(
            config, "key_value_store_allowed_networks", ["192.168.0.0/16"]
        ):
            with self.assertRaises(KeyValueStoreError):
                validate_provider_network(settings)

        redis_settings = RedisInstanceSettings(host="10.2.3.4", tls=True)
        with patch.object(config, "key_value_store_allowed_networks", ["10.0.0.0/8"]):
            validate_provider_network(redis_settings)
        with patch.object(
            config, "key_value_store_allowed_networks", ["192.168.0.0/16"]
        ):
            with self.assertRaises(KeyValueStoreError):
                validate_provider_network(redis_settings)

    def test_redis_is_registered_with_string_store_capabilities(self):
        self.assertTrue(key_value_store_registry.is_configurable("redis"))
        self.assertTrue(key_value_store_registry.is_supported("redis"))
        capabilities = key_value_store_registry.capabilities_for(
            "redis",
            KeyValueStoreKind.KV,
            RedisInstanceSettings(host="192.0.2.10", tls=True),
        )
        self.assertTrue(capabilities.get)
        self.assertTrue(capabilities.list)
        self.assertFalse(capabilities.ttl)

    def test_permissions_are_instance_and_user_specific(self):
        owner_id = uuid4()
        shared_id = uuid4()
        instance = SimpleNamespace(
            owner_id=owner_id,
            permissions={
                str(owner_id): {"operations": ["get", "set"]},
                str(shared_id): {"operations": ["get"]},
            },
        )

        self.assertEqual(
            operation_permissions(instance, owner_id)[0],
            [KeyValueOperation.GET, KeyValueOperation.SET],
        )
        self.assertEqual(
            operation_permissions(instance, shared_id)[0], [KeyValueOperation.GET]
        )
        self.assertEqual(operation_permissions(instance, uuid4())[0], [])

    def test_path_resolution_requires_an_exact_selected_path(self):
        path_id = uuid4()
        paths = [
            KeyValuePath(
                id=path_id, name="development", basePath="team/services"
            ).model_dump(mode="json", by_alias=True)
        ]

        self.assertEqual(
            resolve_scoped_key(paths, path_id, "payments/url"),
            "team/services/payments/url",
        )
        with self.assertRaises(KeyValueStoreError):
            resolve_scoped_key(paths, None, "payments/url")
        with self.assertRaises(KeyValueStoreError):
            resolve_scoped_key(paths, uuid4(), "payments/url")
        with self.assertRaises(KeyValueStoreError):
            resolve_scoped_key(paths, path_id, "../../secrets")

    def test_path_resolution_validates_keys_even_without_configured_paths(self):
        for key in (
            "apps/%2e%2e/secrets",
            "apps/%252e%252e/secrets",
            "apps%2fsecrets",
            "https://provider.example/secrets",
            "C:/secrets",
            r"C:\secrets",
            r"apps\secrets",
        ):
            with self.subTest(key=key), self.assertRaises(KeyValueStoreError):
                resolve_scoped_key([], None, key)

        self.assertEqual(resolve_scoped_key([], None, "teams/東京"), "teams/東京")

    def test_model_foreign_keys_and_per_user_path_selection_are_persistent(self):
        foreign_key = next(
            iter(KeyValueStoreInstance.__table__.c.owner_id.foreign_keys)
        )
        self.assertEqual(foreign_key.target_fullname, "user.id")
        self.assertIn("instance_id", KeyValueStorePathSelection.__table__.c)
        self.assertIn("user_id", KeyValueStorePathSelection.__table__.c)
        self.assertTrue(
            any(index.unique for index in KeyValueStorePathSelection.__table__.indexes)
        )


class ConsulAdapterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.settings = ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501")

    async def test_get_decodes_consul_base64_and_returns_modify_index(self):
        async def handler(request):
            self.assertEqual(request.headers["X-Consul-Token"], "secret-token")
            self.assertEqual(request.url.raw_path.decode(), "/v1/kv/app/key%20name")
            return httpx.Response(
                200,
                json=[
                    {
                        "Key": "app/key name",
                        "Value": base64.b64encode(b"hello").decode(),
                        "ModifyIndex": 7,
                    }
                ],
            )

        adapter = ConsulKeyValueStoreAdapter(
            self.settings, "secret-token", httpx.MockTransport(handler)
        )
        result = await adapter.get("app/key name", KeyValueOperationOptions())

        self.assertTrue(result.found)
        self.assertEqual(result.value, "hello")
        self.assertEqual(result.version, "7")

    async def test_get_can_return_binary_data_as_base64(self):
        transport = httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                json=[
                    {"Value": base64.b64encode(b"\xff\x00").decode(), "ModifyIndex": 2}
                ],
            )
        )
        adapter = ConsulKeyValueStoreAdapter(self.settings, transport=transport)

        result = await adapter.get(
            "binary", KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64)
        )

        self.assertEqual(result.value, base64.b64encode(b"\xff\x00").decode())

    async def test_missing_key_returns_common_not_found_result(self):
        adapter = ConsulKeyValueStoreAdapter(
            self.settings,
            transport=httpx.MockTransport(lambda request: httpx.Response(404)),
        )

        result = await adapter.get("missing", KeyValueOperationOptions())

        self.assertFalse(result.found)

    async def test_set_uses_consul_cas_and_conflicts_are_not_ignored(self):
        captured = {}

        async def handler(request):
            captured["body"] = await request.aread()
            captured["cas"] = request.url.params.get("cas")
            return httpx.Response(200, content=b"true")

        adapter = ConsulKeyValueStoreAdapter(
            self.settings, transport=httpx.MockTransport(handler)
        )
        await adapter.set(
            "app/key",
            "updated",
            KeyValueOperationOptions(ifVersion="13"),
        )
        self.assertEqual(captured, {"body": b"updated", "cas": "13"})

        conflict = ConsulKeyValueStoreAdapter(
            self.settings,
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, content=b"false")
            ),
        )
        with self.assertRaises(KeyValueStoreError) as error:
            await conflict.set(
                "app/key", "updated", KeyValueOperationOptions(ifVersion="13")
            )
        self.assertEqual(error.exception.code, "conflict")

    async def test_delete_uses_native_delete_and_reports_result(self):
        adapter = ConsulKeyValueStoreAdapter(
            self.settings,
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, content=b"true")
            ),
        )
        result = await adapter.delete("app/key", KeyValueOperationOptions())
        self.assertTrue(result.deleted)

    async def test_unsupported_conditions_and_listing_are_rejected(self):
        adapter = ConsulKeyValueStoreAdapter(self.settings)
        self.assertFalse(adapter.capabilities.list)
        self.assertFalse(adapter.capabilities.ttl)
        self.assertFalse(adapter.capabilities.versions)
        self.assertTrue(adapter.capabilities.conditional_write)

        with self.assertRaises(KeyValueStoreError):
            await adapter.get("key", KeyValueOperationOptions(ifVersion="12"))
        with self.assertRaises(KeyValueStoreError):
            await adapter.set("key", "value", KeyValueOperationOptions(ttlSeconds=10))
        with self.assertRaises(KeyValueStoreError):
            await adapter.list("", None, 10)

    async def test_provider_error_details_and_credentials_are_redacted(self):
        adapter = ConsulKeyValueStoreAdapter(
            self.settings,
            "do-not-return-token",
            httpx.MockTransport(
                lambda request: httpx.Response(
                    403, content=b"do-not-return-provider-body"
                )
            ),
        )

        with self.assertRaises(KeyValueStoreError) as error:
            await adapter.get("key", KeyValueOperationOptions())
        self.assertNotIn("do-not-return-token", str(error.exception))
        self.assertNotIn("do-not-return-provider-body", str(error.exception))

    async def test_response_size_is_limited(self):
        adapter = ConsulKeyValueStoreAdapter(
            self.settings,
            transport=httpx.MockTransport(
                lambda request: httpx.Response(
                    200, headers={"Content-Length": str(2 * 1024 * 1024)}
                )
            ),
        )
        with self.assertRaises(KeyValueStoreError) as error:
            await adapter.get("key", KeyValueOperationOptions())
        self.assertEqual(error.exception.code, "provider_response_too_large")

    async def test_value_size_is_limited_after_utf8_and_base64_decoding(self):
        adapter = ConsulKeyValueStoreAdapter(self.settings)
        oversized = "x" * (512 * 1024 + 1)
        with self.assertRaises(KeyValueStoreError) as write_error:
            await adapter.set("key", oversized, KeyValueOperationOptions())
        self.assertEqual(write_error.exception.code, "value_too_large")

        raw_value = b"x" * (512 * 1024 + 1)
        response = httpx.Response(
            200,
            json=[{"Value": base64.b64encode(raw_value).decode(), "ModifyIndex": 1}],
        )
        read_adapter = ConsulKeyValueStoreAdapter(
            self.settings, transport=httpx.MockTransport(lambda request: response)
        )
        with self.assertRaises(KeyValueStoreError) as read_error:
            await read_adapter.get("key", KeyValueOperationOptions())
        self.assertEqual(read_error.exception.code, "value_too_large")

    async def test_timeouts_are_normalized(self):
        async def handler(request):
            raise httpx.ReadTimeout("sensitive network detail")

        adapter = ConsulKeyValueStoreAdapter(
            self.settings, transport=httpx.MockTransport(handler)
        )
        with self.assertRaises(KeyValueStoreError) as error:
            await adapter.get("key", KeyValueOperationOptions())
        self.assertEqual(error.exception.code, "timeout")
        self.assertNotIn("sensitive network detail", str(error.exception))

    async def test_redirect_to_another_target_is_not_followed(self):
        requested_urls = []

        async def handler(request):
            requested_urls.append(str(request.url))
            return httpx.Response(
                302,
                headers={"Location": "https://169.254.169.254/latest/meta-data"},
            )

        adapter = ConsulKeyValueStoreAdapter(
            self.settings, transport=httpx.MockTransport(handler)
        )

        with self.assertRaises(KeyValueStoreError) as error:
            await adapter.get("app/key", KeyValueOperationOptions())

        self.assertEqual(error.exception.code, "provider_unavailable")
        self.assertEqual(requested_urls, ["https://192.0.2.10:8501/v1/kv/app/key"])


class KeyValueRouterTests(unittest.IsolatedAsyncioTestCase):
    async def test_registry_http_client_enforces_tls_and_disables_proxy_and_redirects(
        self,
    ):
        registry = KeyValueStoreRegistry()
        client = SimpleNamespace(is_closed=False)
        settings = self.settings()

        with (
            patch("services.key_value_store.validate_provider_network") as validate,
            patch(
                "services.key_value_store.httpx.AsyncClient", return_value=client
            ) as client_factory,
        ):
            await registry.create_adapter("consul", settings, token=None)

        validate.assert_called_once_with(settings)
        client_factory.assert_called_once()
        self.assertTrue(client_factory.call_args.kwargs["verify"])
        self.assertFalse(client_factory.call_args.kwargs["trust_env"])
        self.assertFalse(client_factory.call_args.kwargs["follow_redirects"])

    async def test_provider_catalog_is_complete_and_matches_the_adapter_registry(self):
        providers = await list_store_providers()
        self.assertEqual(len(providers), 16)
        self.assertEqual(
            {item["id"] for item in providers},
            {
                "redis",
                "valkey",
                "memcached",
                "etcd",
                "consul",
                "dynamodb",
                "rocksdb",
                "leveldb",
                "vault",
                "openbao",
                "aws-secrets-manager",
                "azure-key-vault",
                "google-secret-manager",
                "infisical",
                "doppler",
                "akeyless",
            },
        )
        self.assertEqual(
            {item["id"] for item in providers if item["supported"]},
            {"consul", "vault", "openbao", "redis"},
        )

    async def test_registry_capabilities_match_vault_engine_version(self):
        registry = KeyValueStoreRegistry()
        for version, supports_versions in ((1, False), (2, True)):
            with self.subTest(version=version):
                capabilities = registry.capabilities_for(
                    "vault",
                    KeyValueStoreKind.SECRET,
                    VaultInstanceSettings(
                        baseUrl="https://192.0.2.10:8200", kvVersion=version
                    ),
                )
                self.assertEqual(capabilities.versions, supports_versions)
                self.assertEqual(capabilities.conditional_write, supports_versions)
                self.assertFalse(capabilities.ttl)
                self.assertFalse(capabilities.list)

        unknown = registry.capabilities_for("future-provider", KeyValueStoreKind.KV)
        self.assertFalse(unknown.get)
        self.assertFalse(unknown.binary_values)

    async def test_registry_does_not_treat_a_new_provider_as_vault(self):
        registry = KeyValueStoreRegistry()
        registry._providers.add("future-provider")

        with patch("services.key_value_store.validate_provider_network"):
            with self.assertRaises(KeyValueStoreError) as error:
                await registry.create_adapter(
                    "future-provider", self.settings(), token=None
                )

        self.assertEqual(error.exception.code, "unsupported_operation")

    async def test_operation_rejects_options_without_provider_capabilities(self):
        instance_id = uuid4()
        user = SimpleNamespace(id=uuid4())
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=user.id,
            workspace_id=uuid4(),
            provider_id="vault",
            store_kind="secret",
            template_id=None,
            permissions={str(user.id): {"operations": ["get"]}},
            paths=[],
            settings=VaultInstanceSettings(
                baseUrl="https://192.0.2.10:8200", kvVersion=1
            ).model_dump(mode="json", by_alias=True),
        )
        unsupported_options = [
            KeyValueOperationOptions(version="1"),
            KeyValueOperationOptions(ifVersion="1"),
            KeyValueOperationOptions(ttlSeconds=60),
        ]

        for options in unsupported_options:
            request = KeyValueOperationRequest(
                instanceId=instance_id, operation="get", key="app/key", options=options
            )
            with self.subTest(options=options.model_dump(exclude_none=True)):
                with (
                    patch(
                        "router.kv._instance_or_404",
                        new=AsyncMock(return_value=instance),
                    ),
                    patch("router.kv.require_workspace_access", new=AsyncMock()),
                    patch(
                        "router.kv._connection",
                        new=AsyncMock(
                            return_value=(
                                VaultInstanceSettings(
                                    baseUrl="https://192.0.2.10:8200", kvVersion=1
                                ),
                                "token",
                            )
                        ),
                    ),
                    patch(
                        "router.kv.key_value_store_registry.create_adapter",
                        new=AsyncMock(),
                    ) as create_adapter,
                ):
                    with self.assertRaises(HTTPException) as error:
                        await execute_store_operation(request, user, SimpleNamespace())

                self.assertEqual(error.exception.status_code, 501)
                self.assertEqual(
                    error.exception.detail["code"], "unsupported_capability"
                )
                create_adapter.assert_not_awaited()

    async def test_all_data_operations_use_the_shared_router_contract(self):
        instance_id = uuid4()
        user = SimpleNamespace(id=uuid4())
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(user.id): {"operations": ["get"]}},
            paths=[],
        )
        adapter = SimpleNamespace(
            get=AsyncMock(return_value=KeyValueOperationResult(found=True, value="ok"))
        )
        request = KeyValueOperationRequest(
            instanceId=instance_id, operation="get", key="app/key"
        )
        db = SimpleNamespace()

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._connection",
                new=AsyncMock(return_value=(self.settings(), None)),
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter",
                new=AsyncMock(return_value=adapter),
            ),
        ):
            response = await execute_store_operation(request, user, db)

        self.assertEqual(response.result.value, "ok")
        adapter.get.assert_awaited_once_with("app/key", request.options)

    async def test_ungranted_write_is_rejected_before_provider_call(self):
        instance_id = uuid4()
        owner_id = uuid4()
        user = SimpleNamespace(id=uuid4())
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=owner_id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(owner_id): {"operations": ["get"]}},
            paths=[],
        )
        request = KeyValueOperationRequest(
            instanceId=instance_id, operation="set", key="app/key", value="secret"
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv.key_value_store_registry.create_adapter"
            ) as create_adapter,
        ):
            with self.assertRaises(HTTPException) as error:
                await execute_store_operation(request, user, SimpleNamespace())

        self.assertEqual(error.exception.status_code, 403)
        create_adapter.assert_not_called()

    async def test_provider_catalog_marks_implemented_providers_supported(self):
        providers = await list_store_providers()
        self.assertTrue(
            next(item for item in providers if item["id"] == "consul")["supported"]
        )
        self.assertTrue(
            next(item for item in providers if item["id"] == "vault")["supported"]
        )
        self.assertTrue(
            next(item for item in providers if item["id"] == "openbao")["supported"]
        )
        self.assertTrue(
            next(item for item in providers if item["id"] == "redis")["supported"]
        )

    @staticmethod
    def settings():
        return ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501")


if __name__ == "__main__":
    unittest.main()
