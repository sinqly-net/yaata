import base64
import json
import unittest
from types import SimpleNamespace
from urllib.parse import unquote
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from models import get_db
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueEncoding,
    KeyValueOperationOptions,
    KeyValueStoreKind,
    RedisInstanceSettings,
    VaultInstanceSettings,
)
from services.key_value_store import KeyValueStoreError, KeyValueStoreRegistry
from services.key_value_store import key_value_store_registry
from utils.current_user import get_current_user


class KeyValueStoreContractTests(unittest.IsolatedAsyncioTestCase):
    PROVIDERS = (
        ("consul", None),
        ("vault", 1),
        ("vault", 2),
        ("openbao", 1),
        ("openbao", 2),
    )

    def _settings(self, provider_id, version):
        if provider_id == "consul":
            return ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501")
        return VaultInstanceSettings(
            baseUrl="https://192.0.2.10:8200", mount="secret", kvVersion=version
        )

    def _provider_transport(self, provider_id, version):
        records = {}
        requests = []

        async def handler(request):
            requests.append(request)
            path = unquote(request.url.path)

            if provider_id == "consul":
                if path == "/v1/status/leader":
                    return httpx.Response(200, content=b'"leader:8300"')
                key = path.removeprefix("/v1/kv/")
                if request.method == "GET":
                    values = records.get(key)
                    if not values:
                        return httpx.Response(404)
                    return httpx.Response(
                        200,
                        json=[
                            {
                                "Value": base64.b64encode(values[-1]).decode("ascii"),
                                "ModifyIndex": len(values),
                            }
                        ],
                    )
                if request.method == "PUT":
                    current_version = len(records.get(key, []))
                    cas = request.url.params.get("cas")
                    if cas is not None and int(cas) != current_version:
                        return httpx.Response(200, content=b"false")
                    records.setdefault(key, []).append(request.content)
                    return httpx.Response(200, content=b"true")
                if request.method == "DELETE":
                    existed = key in records
                    records.pop(key, None)
                    return httpx.Response(200, content=b"true" if existed else b"false")

            if path == "/v1/sys/health":
                return httpx.Response(200, json={"sealed": False})

            prefix = "/v1/secret/"
            relative_path = path.removeprefix(prefix)
            is_v2 = relative_path.startswith("data/")
            key = relative_path.removeprefix("data/") if is_v2 else relative_path

            if request.method == "GET":
                versions = records.get(key, [])
                if not versions:
                    return httpx.Response(404)
                requested_version = request.url.params.get("version")
                stored = (
                    versions[int(requested_version) - 1]
                    if requested_version is not None
                    else versions[-1]
                )
                if is_v2:
                    payload = {
                        "data": {
                            "data": stored,
                            "metadata": {"version": len(versions)},
                        }
                    }
                else:
                    payload = {"data": stored}
                return httpx.Response(200, json=payload)

            if request.method in {"POST", "PUT"}:
                payload = json.loads(request.content)
                stored = payload.get("data", payload) if is_v2 else payload
                options = payload.get("options", {})
                expected_version = options.get("cas")
                if expected_version is not None and int(expected_version) != len(
                    records.get(key, [])
                ):
                    return httpx.Response(
                        400, content=b"check-and-set parameter did not match"
                    )
                records.setdefault(key, []).append(stored)
                if is_v2:
                    return httpx.Response(
                        200, json={"data": {"version": len(records[key])}}
                    )
                return httpx.Response(204)

            if request.method == "DELETE":
                existed = key in records
                records.pop(key, None)
                return httpx.Response(204 if existed else 404)

            return httpx.Response(404)

        return httpx.MockTransport(handler), requests

    async def _registry_adapter(self, provider_id, version, transport):
        registry = KeyValueStoreRegistry()
        registry._client = httpx.AsyncClient(transport=transport)
        settings = self._settings(provider_id, version)
        with patch("services.key_value_store.validate_provider_network"):
            adapter = await registry.create_adapter(
                provider_id,
                settings,
                "test-token",
                connection_key=f"{provider_id}-{version}",
            )
        return registry, adapter, settings

    async def test_fixed_registry_and_capabilities_match_adapter_contract(self):
        registry = KeyValueStoreRegistry()
        for provider_id, version in self.PROVIDERS:
            with self.subTest(provider=provider_id, version=version):
                settings = self._settings(provider_id, version)
                kind = (
                    KeyValueStoreKind.KV
                    if provider_id == "consul"
                    else KeyValueStoreKind.SECRET
                )
                capabilities = registry.capabilities_for(provider_id, kind, settings)
                self.assertTrue(registry.is_supported(provider_id))
                self.assertTrue(capabilities.get)
                self.assertTrue(capabilities.set)
                self.assertTrue(capabilities.delete)
                self.assertTrue(capabilities.exists)
                self.assertTrue(capabilities.health)
                self.assertTrue(capabilities.binary_values)
                self.assertFalse(capabilities.list)
                self.assertFalse(capabilities.ttl)
                self.assertEqual(
                    capabilities.versions,
                    provider_id in {"vault", "openbao"} and version == 2,
                )
                self.assertEqual(
                    capabilities.conditional_write,
                    provider_id == "consul"
                    or (provider_id in {"vault", "openbao"} and version == 2),
                )

        redis_capabilities = registry.capabilities_for(
            "redis",
            KeyValueStoreKind.KV,
            RedisInstanceSettings(host="192.0.2.10", tls=True),
        )
        self.assertTrue(registry.is_supported("redis"))
        self.assertTrue(redis_capabilities.get)
        self.assertTrue(redis_capabilities.set)
        self.assertTrue(redis_capabilities.delete)
        self.assertTrue(redis_capabilities.exists)
        self.assertTrue(redis_capabilities.list)
        self.assertTrue(redis_capabilities.health)
        self.assertFalse(redis_capabilities.ttl)
        self.assertFalse(redis_capabilities.conditional_write)
        with self.assertRaises(KeyValueStoreError):
            await registry.create_adapter("redis", self._settings("consul", None), None)

    async def test_supported_operations_encoding_and_health_follow_common_contract(
        self,
    ):
        for provider_id, version in self.PROVIDERS:
            transport, requests = self._provider_transport(provider_id, version)
            registry, adapter, _ = await self._registry_adapter(
                provider_id, version, transport
            )
            with self.subTest(provider=provider_id, version=version):
                try:
                    self.assertTrue((await adapter.health()).healthy)

                    await adapter.set(
                        "team/message", "Grüße 🔒", KeyValueOperationOptions()
                    )
                    result = await adapter.get(
                        "team/message", KeyValueOperationOptions()
                    )
                    self.assertTrue(result.found)
                    self.assertEqual(result.value, "Grüße 🔒")
                    self.assertTrue(
                        (
                            await adapter.exists(
                                "team/message", KeyValueOperationOptions()
                            )
                        ).exists
                    )

                    binary = "AP8="
                    await adapter.set(
                        "team/binary",
                        binary,
                        KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64),
                    )
                    binary_result = await adapter.get(
                        "team/binary",
                        KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64),
                    )
                    self.assertEqual(binary_result.value, binary)

                    capabilities = adapter.capabilities
                    if capabilities.conditional_write:
                        current = await adapter.get(
                            "team/message", KeyValueOperationOptions()
                        )
                        await adapter.set(
                            "team/message",
                            "updated",
                            KeyValueOperationOptions(ifVersion=current.version),
                        )
                        with self.assertRaises(KeyValueStoreError) as conflict:
                            await adapter.set(
                                "team/message",
                                "stale",
                                KeyValueOperationOptions(ifVersion="999"),
                            )
                        self.assertEqual(conflict.exception.code, "conflict")

                    if capabilities.versions:
                        historical = await adapter.get(
                            "team/message", KeyValueOperationOptions(version="1")
                        )
                        self.assertEqual(historical.value, "Grüße 🔒")
                    else:
                        with self.assertRaises(KeyValueStoreError):
                            await adapter.get(
                                "team/message", KeyValueOperationOptions(version="1")
                            )

                    with self.assertRaises(KeyValueStoreError):
                        await adapter.set(
                            "team/message",
                            "expires",
                            KeyValueOperationOptions(ttlSeconds=60),
                        )
                    with self.assertRaises(KeyValueStoreError):
                        await adapter.list("team", None, 10)

                    deleted = await adapter.delete(
                        "team/message", KeyValueOperationOptions()
                    )
                    self.assertTrue(deleted.deleted)
                    self.assertFalse(
                        (
                            await adapter.exists(
                                "team/message", KeyValueOperationOptions()
                            )
                        ).exists
                    )
                    self.assertGreaterEqual(len(requests), 8)
                finally:
                    await registry.close()

    async def test_asgi_enforces_grants_and_disabled_capabilities_before_io(self):
        provider_requests = []

        async def handler(request):
            provider_requests.append(request)
            if request.url.path == "/v1/kv/team/message":
                return httpx.Response(404)
            if request.url.path == "/v1/status/leader":
                return httpx.Response(200, content=b'"leader:8300"')
            return httpx.Response(404)

        user = SimpleNamespace(id=uuid4())
        instance_id = uuid4()
        workspace_id = uuid4()
        settings = self._settings("consul", None)
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=user.id,
            workspace_id=workspace_id,
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(user.id): {"operations": ["get", "list", "health"]}},
            paths=[],
            settings=settings.model_dump(mode="json", by_alias=True),
        )
        db = AsyncMock()
        app = FastAPI()
        from router.kv import router

        app.include_router(router)
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_db] = lambda: db
        client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

        await key_value_store_registry.close()
        key_value_store_registry._client = httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        )
        try:
            with (
                patch(
                    "router.kv._instance_or_404",
                    new=AsyncMock(return_value=instance),
                ),
                patch("router.kv.require_workspace_access", new=AsyncMock()),
                patch(
                    "router.kv._connection",
                    new=AsyncMock(return_value=(settings, None)),
                ),
                patch("services.key_value_store.validate_provider_network"),
            ):
                get_response = await client.post(
                    "/kv/operations",
                    json={
                        "instanceId": str(instance_id),
                        "operation": "get",
                        "key": "team/message",
                    },
                )
                self.assertEqual(get_response.status_code, 200, get_response.text)
                self.assertFalse(get_response.json()["result"]["found"])
                request_count = len(provider_requests)

                list_response = await client.post(
                    "/kv/operations",
                    json={"instanceId": str(instance_id), "operation": "list"},
                )
                self.assertEqual(list_response.status_code, 501, list_response.text)
                self.assertEqual(len(provider_requests), request_count)

                ttl_response = await client.post(
                    "/kv/operations",
                    json={
                        "instanceId": str(instance_id),
                        "operation": "set",
                        "key": "team/message",
                        "value": "temporary",
                        "options": {"ttlSeconds": 60},
                    },
                )
                self.assertEqual(ttl_response.status_code, 403, ttl_response.text)
                self.assertEqual(len(provider_requests), request_count)

                instance.permissions[str(user.id)]["operations"] = ["get", "set"]
                unsupported_ttl = await client.post(
                    "/kv/operations",
                    json={
                        "instanceId": str(instance_id),
                        "operation": "set",
                        "key": "team/message",
                        "value": "temporary",
                        "options": {"ttlSeconds": 60},
                    },
                )
                self.assertEqual(unsupported_ttl.status_code, 501, unsupported_ttl.text)
                self.assertEqual(len(provider_requests), request_count)
        finally:
            await client.aclose()
            await key_value_store_registry.close()


if __name__ == "__main__":
    unittest.main()
