import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient

from config import config
from models import get_db
from router.kv import list_store_instances, router
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueOperation,
    KeyValueOperationResult,
    KeyValuePath,
    KeyValueStoreCapabilities,
    KeyValueStoreInstanceDTO,
    KeyValueStoreKind,
    RedisInstanceSettings,
    VaultInstanceSettings,
)
from services.key_value_store import KeyValueStoreError, decrypt_credential
from utils.current_user import get_current_user


class KeyValueStoreApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.user = SimpleNamespace(id=uuid4())
        self.db = AsyncMock()
        self.db.add = Mock()
        selection_result = Mock()
        selection_result.scalars.return_value.all.return_value = []
        selection_result.scalar_one_or_none.return_value = None
        self.db.execute = AsyncMock(return_value=selection_result)
        self.app = FastAPI()
        self.app.include_router(router)
        self.app.dependency_overrides[get_current_user] = lambda: self.user
        self.app.dependency_overrides[get_db] = lambda: self.db
        self.client = AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://test"
        )

    async def asyncTearDown(self):
        await self.client.aclose()

    def _instance_dto(self, instance, has_credential=True):
        settings = ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501")
        return KeyValueStoreInstanceDTO(
            id=instance.id,
            providerId=instance.provider_id,
            displayName=instance.display_name,
            storeKind=KeyValueStoreKind(instance.store_kind),
            workspaceId=instance.workspace_id,
            templateId=instance.template_id,
            consul=settings if instance.provider_id == "consul" else None,
            vault=(
                VaultInstanceSettings(baseUrl="https://192.0.2.10:8200")
                if instance.provider_id in {"vault", "openbao"}
                else None
            ),
            redis=(
                RedisInstanceSettings.model_validate(instance.settings)
                if instance.provider_id == "redis"
                else None
            ),
            paths=[KeyValuePath.model_validate(path) for path in instance.paths],
            selectedPathId=None,
            operations=[KeyValueOperation.GET],
            grants={},
            capabilities=KeyValueStoreCapabilities(
                storeKind=KeyValueStoreKind(instance.store_kind),
                get=True,
                set=instance.provider_id == "redis",
                delete=instance.provider_id == "redis",
                exists=instance.provider_id == "redis",
                list=instance.provider_id == "redis",
                health=instance.provider_id == "redis",
                binaryValues=instance.provider_id == "redis",
            ),
            hasCredential=has_credential,
            isOwner=True,
            canManage=True,
            supported=True,
            available=True,
        )

    async def test_validation_errors_redact_inputs_for_create_update_and_operations(
        self,
    ):
        instance_id = uuid4()
        cases = [
            (
                "POST",
                "/kv/instances",
                {
                    "workspaceId": "not-a-uuid",
                    "displayName": "safe",
                    "credential": "create-secret-value",
                },
                ("create-secret-value", "not-a-uuid"),
            ),
            (
                "PUT",
                f"/kv/instances/{instance_id}",
                {
                    "displayName": "",
                    "operations": ["get"],
                    "paths": [],
                    "consul": {
                        "baseUrl": "https://user:update-secret-value@192.0.2.10"
                    },
                },
                ("update-secret-value", "https://user:"),
            ),
            (
                "POST",
                "/kv/operations",
                {
                    "instanceId": str(instance_id),
                    "operation": "get",
                    "key": "../operation-secret-key",
                    "value": "operation-secret-value",
                },
                ("operation-secret-key", "operation-secret-value"),
            ),
        ]

        for method, path, body, sensitive_values in cases:
            with self.subTest(path=path):
                response = await self.client.request(method, path, json=body)
                self.assertEqual(response.status_code, 422)
                for sensitive_value in sensitive_values:
                    self.assertNotIn(sensitive_value, response.text)
                self.assertEqual(
                    response.json(),
                    {"detail": "Invalid key-value store request"},
                )

    async def test_instance_listing_keeps_accessible_instances(self):
        workspace_id = uuid4()
        instance = SimpleNamespace(
            owner_id=self.user.id,
            permissions={str(self.user.id): {"operations": ["get"]}},
        )
        result = Mock()
        result.scalars.return_value.all.return_value = [instance]
        self.db.execute = AsyncMock(return_value=result)
        instance_dto = object()

        with (
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._instance_dto", new=AsyncMock(return_value=instance_dto)
            ) as serialize_instance,
        ):
            instances = await list_store_instances(workspace_id, self.user, self.db)

        self.assertEqual(instances, [instance_dto])
        serialize_instance.assert_awaited_once_with(instance, self.user, self.db)

    async def test_create_persists_provider_kind_paths_and_encrypted_credential(self):
        workspace_id = uuid4()
        path_id = uuid4()
        credential = "create-secret-value"

        with (
            patch.object(
                config, "key_value_store_encryption_key", "test-key-for-encryption"
            ),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch("router.kv.validate_provider_network"),
            patch("router.kv._validate_grants", new=AsyncMock(return_value={})),
        ):
            response = await self.client.post(
                "/kv/instances",
                json={
                    "workspaceId": str(workspace_id),
                    "providerId": "consul",
                    "displayName": "Services",
                    "storeKind": "kv",
                    "consul": {"baseUrl": "https://192.0.2.10:8501"},
                    "credential": credential,
                    "operations": ["get", "set"],
                    "paths": [
                        {
                            "id": str(path_id),
                            "name": "production",
                            "basePath": "team/services",
                        }
                    ],
                },
            )

        self.assertEqual(response.status_code, 200, response.text)
        stored = self.db.add.call_args.args[0]
        self.assertEqual(stored.provider_id, "consul")
        self.assertEqual(stored.store_kind, "kv")
        self.assertEqual(stored.settings["baseUrl"], "https://192.0.2.10:8501")
        self.assertEqual(stored.paths[0]["id"], str(path_id))
        self.assertEqual(
            stored.permissions[str(self.user.id)]["operations"], ["get", "set"]
        )
        self.assertNotEqual(stored.encrypted_credential, credential)
        with patch.object(
            config, "key_value_store_encryption_key", "test-key-for-encryption"
        ):
            self.assertEqual(
                decrypt_credential(stored.encrypted_credential), credential
            )
        self.assertTrue(response.json()["hasCredential"])
        self.assertEqual(response.json()["storeKind"], "kv")
        self.assertTrue(response.json()["capabilities"]["get"])
        self.assertNotIn("credential", response.json())
        self.assertNotIn(credential, response.text)

    async def test_redis_create_encrypts_password_and_enables_operations(self):
        workspace_id = uuid4()
        credential = "redis-password-do-not-return"
        with (
            patch.object(
                config, "key_value_store_encryption_key", "test-key-for-encryption"
            ),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch("router.kv.validate_provider_network") as validate_network,
        ):
            response = await self.client.post(
                "/kv/instances",
                json={
                    "workspaceId": str(workspace_id),
                    "providerId": "redis",
                    "displayName": "Development Redis",
                    "storeKind": "kv",
                    "redis": {
                        "host": "127.0.0.1",
                        "port": 6379,
                        "database": 2,
                        "username": "yaata-user",
                        "tls": False,
                        "allowInsecureLoopback": True,
                    },
                    "credential": credential,
                    "operations": ["get", "set", "exists", "list", "health"],
                    "paths": [],
                    "grants": [],
                },
            )

        self.assertEqual(response.status_code, 200, response.text)
        stored = self.db.add.call_args.args[0]
        self.assertEqual(stored.provider_id, "redis")
        self.assertEqual(stored.store_kind, "kv")
        self.assertEqual(stored.settings["host"], "127.0.0.1")
        self.assertEqual(stored.settings["database"], 2)
        self.assertEqual(
            stored.permissions[str(self.user.id)]["operations"],
            ["get", "set", "exists", "list", "health"],
        )
        self.assertNotEqual(stored.encrypted_credential, credential)
        with patch.object(
            config, "key_value_store_encryption_key", "test-key-for-encryption"
        ):
            self.assertEqual(
                decrypt_credential(stored.encrypted_credential), credential
            )
        self.assertEqual(response.json()["redis"]["username"], "yaata-user")
        self.assertTrue(response.json()["supported"])
        self.assertTrue(response.json()["available"])
        self.assertEqual(
            response.json()["operations"], ["get", "set", "exists", "list", "health"]
        )
        self.assertTrue(response.json()["capabilities"]["get"])
        self.assertTrue(response.json()["capabilities"]["list"])
        self.assertTrue(response.json()["hasCredential"])
        self.assertNotIn(credential, response.text)
        self.assertEqual(validate_network.call_count, 2)

    async def test_redis_provider_is_listed_as_supported(self):
        response = await self.client.get("/kv/providers")
        self.assertEqual(response.status_code, 200, response.text)
        redis_provider = next(
            provider for provider in response.json() if provider["id"] == "redis"
        )
        self.assertTrue(redis_provider["supported"])

    async def test_redis_update_keeps_credentials_and_changes_connection_settings(self):
        instance_id = uuid4()
        encrypted_credential = "encrypted-redis-password"
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="redis",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": []}},
            paths=[],
            settings={"host": "192.0.2.10", "port": 6379, "database": 0},
            encrypted_credential=encrypted_credential,
            display_name="Old Redis",
        )
        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv._require_manage_access", new=AsyncMock()),
            patch("router.kv._template_for_instance", return_value=None),
            patch("router.kv.validate_provider_network"),
            patch("router.kv._validate_grants", new=AsyncMock(return_value={})),
            patch(
                "router.kv._instance_dto",
                new=AsyncMock(
                    side_effect=lambda item, user, db: self._instance_dto(item)
                ),
            ),
            patch("router.kv.encrypt_credential", side_effect=AssertionError),
        ):
            response = await self.client.put(
                f"/kv/instances/{instance_id}",
                json={
                    "displayName": "Updated Redis",
                    "redis": {
                        "host": "192.0.2.11",
                        "port": 6380,
                        "database": 3,
                        "username": "updated-user",
                        "tls": True,
                    },
                    "credential": "",
                    "operations": [],
                    "paths": [],
                    "grants": [],
                },
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(instance.display_name, "Updated Redis")
        self.assertEqual(instance.settings["host"], "192.0.2.11")
        self.assertEqual(instance.settings["database"], 3)
        self.assertEqual(instance.encrypted_credential, encrypted_credential)
        self.assertTrue(response.json()["supported"])
        self.assertEqual(response.json()["operations"], ["get"])
        self.assertNotIn(encrypted_credential, response.text)

    async def test_redis_list_uses_selected_path_and_rejects_root_scan_without_prefix(
        self,
    ):
        instance_id = uuid4()
        path_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="redis",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["list"]}},
            paths=[{"id": str(path_id), "name": "team", "basePath": "team"}],
            settings={"host": "127.0.0.1", "tls": False, "allowInsecureLoopback": True},
        )
        adapter = SimpleNamespace(
            list=AsyncMock(
                return_value=KeyValueOperationResult(
                    keys=["keys/a"], nextCursor="opaque"
                )
            ),
            aclose=AsyncMock(),
        )
        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch("router.kv._selected_path_id", new=AsyncMock(return_value=path_id)),
            patch(
                "router.kv._connection",
                new=AsyncMock(
                    return_value=(
                        RedisInstanceSettings(
                            host="127.0.0.1", tls=False, allowInsecureLoopback=True
                        ),
                        "private-password",
                    )
                ),
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter",
                new=AsyncMock(return_value=adapter),
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "pathId": str(path_id),
                    "operation": "list",
                    "options": {"prefix": "keys/", "limit": 1},
                },
            )
        self.assertEqual(response.status_code, 200, response.text)
        create_adapter.assert_awaited_once()
        adapter.list.assert_awaited_once_with(
            prefix="team/keys/",
            cursor=None,
            limit=1,
            scope_prefix="team/",
            cursor_scope=f"{instance_id}:{self.user.id}:{path_id}:team/keys/",
        )
        self.assertEqual(response.json()["result"]["keys"], ["keys/a"])
        self.assertEqual(response.json()["result"]["nextCursor"], "opaque")
        adapter.aclose.assert_awaited_once()

        adapter.list.reset_mock()
        instance.paths = []
        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "pathId": str(path_id),
                    "operation": "list",
                },
            )
        self.assertEqual(response.status_code, 400, response.text)
        create_adapter.assert_not_awaited()

    async def test_update_rejects_settings_for_a_different_provider_without_mutation(
        self,
    ):
        instance_id = uuid4()
        for provider_id, store_kind, settings, foreign_field, foreign_settings in (
            (
                "consul",
                "kv",
                {"baseUrl": "https://192.0.2.10:8501"},
                "vault",
                {"baseUrl": "https://192.0.2.11:8200"},
            ),
            (
                "vault",
                "secret",
                {"baseUrl": "https://192.0.2.10:8200"},
                "consul",
                {"baseUrl": "https://192.0.2.11:8501"},
            ),
        ):
            with self.subTest(provider=provider_id):
                instance = SimpleNamespace(
                    id=instance_id,
                    owner_id=self.user.id,
                    workspace_id=uuid4(),
                    provider_id=provider_id,
                    store_kind=store_kind,
                    template_id=None,
                    permissions={},
                    paths=[],
                    settings=settings,
                    encrypted_credential="existing-encrypted-credential",
                    display_name="Existing",
                )

                with (
                    patch(
                        "router.kv._instance_or_404",
                        new=AsyncMock(return_value=instance),
                    ),
                    patch("router.kv._require_manage_access", new=AsyncMock()),
                    patch("router.kv._template_for_instance", return_value=None),
                    patch("router.kv._validate_grants", new=AsyncMock(return_value={})),
                ):
                    response = await self.client.put(
                        f"/kv/instances/{instance_id}",
                        json={
                            "displayName": "Must not be applied",
                            "operations": ["get"],
                            "paths": [],
                            foreign_field: foreign_settings,
                        },
                    )

                self.assertEqual(response.status_code, 400)
                self.assertEqual(instance.display_name, "Existing")
                self.assertEqual(instance.settings, settings)
                self.db.commit.assert_not_awaited()

    async def test_empty_credential_update_preserves_encrypted_credential(self):
        instance_id = uuid4()
        encrypted_credential = "existing-encrypted-credential"
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={},
            paths=[],
            settings={"baseUrl": "https://192.0.2.10:8501"},
            encrypted_credential=encrypted_credential,
            display_name="Existing",
        )
        self.db.execute.return_value.scalars.return_value.all.return_value = []

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv._require_manage_access", new=AsyncMock()),
            patch("router.kv._template_for_instance", return_value=None),
            patch("router.kv._validate_grants", new=AsyncMock(return_value={})),
            patch(
                "router.kv._instance_dto",
                new=AsyncMock(return_value=self._instance_dto(instance)),
            ),
            patch("router.kv.encrypt_credential", side_effect=AssertionError),
        ):
            response = await self.client.put(
                f"/kv/instances/{instance_id}",
                json={
                    "displayName": "Updated",
                    "credential": "",
                    "operations": ["get"],
                    "paths": [],
                },
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(instance.encrypted_credential, encrypted_credential)
        self.assertEqual(instance.display_name, "Updated")
        self.assertTrue(response.json()["hasCredential"])
        self.assertNotIn("credential", response.json())

    async def test_path_selection_respects_effective_template_operations(self):
        instance_id = uuid4()
        path_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=uuid4(),
            workspace_id=uuid4(),
            template_id="shared-template",
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[{"id": str(path_id), "name": "restricted", "basePath": "safe"}],
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._effective_operations", return_value=([], False, False, None)
            ),
        ):
            response = await self.client.put(
                f"/kv/instances/{instance_id}/selection",
                json={"selectedPathId": str(path_id)},
            )

        self.assertEqual(response.status_code, 403, response.text)
        self.db.commit.assert_not_awaited()

    async def test_path_scoped_operation_rejects_an_unselected_path_before_adapter(
        self,
    ):
        instance_id = uuid4()
        path_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[{"id": str(path_id), "name": "development", "basePath": "team"}],
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "pathId": str(path_id),
                    "operation": "get",
                    "key": "service/url",
                },
            )

        self.assertEqual(response.status_code, 400, response.text)
        create_adapter.assert_not_awaited()

    async def test_operation_rejects_missing_workspace_access_before_provider_call(
        self,
    ):
        instance_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[],
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch(
                "router.kv.require_workspace_access",
                new=AsyncMock(side_effect=HTTPException(status_code=403)),
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "get",
                    "key": "service/url",
                },
            )

        self.assertEqual(response.status_code, 403, response.text)
        create_adapter.assert_not_awaited()

    async def test_operation_rejects_ungranted_operation_before_provider_call(self):
        instance_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=uuid4(),
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[],
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "set",
                    "key": "service/url",
                    "value": "https://service.example",
                },
            )

        self.assertEqual(response.status_code, 403, response.text)
        create_adapter.assert_not_awaited()

    async def test_redis_set_passes_ttl_and_keeps_cas_disabled(self):
        instance_id = uuid4()
        settings = RedisInstanceSettings(
            host="127.0.0.1", tls=False, allowInsecureLoopback=True
        )
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="redis",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get", "set"]}},
            paths=[],
            settings=settings.model_dump(mode="json", by_alias=True),
        )
        adapter = SimpleNamespace(
            set=AsyncMock(return_value=KeyValueOperationResult(found=True)),
            aclose=AsyncMock(),
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._connection", new=AsyncMock(return_value=(settings, None))
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter",
                new=AsyncMock(return_value=adapter),
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "set",
                    "key": "temporary/value",
                    "value": "temporary",
                    "options": {"ttlSeconds": 90},
                },
            )
            cas_response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "set",
                    "key": "temporary/value",
                    "value": "updated",
                    "options": {"ifVersion": "1"},
                },
            )
            wrong_operation_response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "get",
                    "key": "temporary/value",
                    "options": {"ttlSeconds": 90},
                },
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["result"]["found"], True)
        self.assertEqual(adapter.set.await_args.args[2].ttl_seconds, 90)
        self.assertEqual(cas_response.status_code, 501, cas_response.text)
        self.assertEqual(
            wrong_operation_response.status_code, 501, wrong_operation_response.text
        )
        self.assertEqual(create_adapter.await_count, 1)

    async def test_operation_rejects_unknown_instance_before_provider_call(self):
        instance_id = uuid4()

        with patch(
            "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
        ) as create_adapter:
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "get",
                    "key": "service/url",
                },
            )

        self.assertEqual(response.status_code, 404, response.text)
        create_adapter.assert_not_awaited()

    async def test_health_operation_requires_an_explicit_health_grant_for_owner(self):
        instance_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[],
        )
        adapter = SimpleNamespace(
            health=AsyncMock(return_value=SimpleNamespace(healthy=True))
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._connection",
                new=AsyncMock(
                    return_value=(
                        ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501"),
                        None,
                    )
                ),
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter",
                new=AsyncMock(return_value=adapter),
            ) as create_adapter,
        ):
            response = await self.client.post(f"/kv/instances/{instance_id}/test")

        self.assertEqual(response.status_code, 403, response.text)
        create_adapter.assert_not_awaited()
        adapter.health.assert_not_awaited()

    async def test_unknown_provider_failure_is_redacted_at_the_api_boundary(self):
        instance_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["get"]}},
            paths=[],
        )
        adapter = SimpleNamespace(
            get=AsyncMock(
                side_effect=KeyValueStoreError(
                    "unrecognized_provider_error",
                    "token=private-token value=private-value",
                    500,
                )
            )
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv._connection",
                new=AsyncMock(
                    return_value=(
                        ConsulInstanceSettings(baseUrl="https://192.0.2.10:8501"),
                        "private-token",
                    )
                ),
            ),
            patch(
                "router.kv.key_value_store_registry.create_adapter",
                new=AsyncMock(return_value=adapter),
            ),
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "get",
                    "key": "service/url",
                },
            )

        self.assertEqual(response.status_code, 502, response.text)
        self.assertEqual(response.json()["detail"]["code"], "provider_unavailable")
        self.assertNotIn("private-token", response.text)
        self.assertNotIn("private-value", response.text)

    async def test_list_is_disabled_before_provider_adapter_creation(self):
        instance_id = uuid4()
        instance = SimpleNamespace(
            id=instance_id,
            owner_id=self.user.id,
            workspace_id=uuid4(),
            provider_id="consul",
            store_kind="kv",
            template_id=None,
            permissions={str(self.user.id): {"operations": ["list"]}},
            paths=[],
        )

        with (
            patch("router.kv._instance_or_404", new=AsyncMock(return_value=instance)),
            patch("router.kv.require_workspace_access", new=AsyncMock()),
            patch(
                "router.kv.key_value_store_registry.create_adapter", new=AsyncMock()
            ) as create_adapter,
        ):
            response = await self.client.post(
                "/kv/operations",
                json={
                    "instanceId": str(instance_id),
                    "operation": "list",
                    "options": {"prefix": "apps", "limit": 20},
                },
            )

        self.assertEqual(response.status_code, 501, response.text)
        create_adapter.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
