import unittest
from uuid import uuid4

from pydantic import ValidationError

from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueOperation,
    KeyValueOperationOptions,
    KeyValueOperationRequest,
    KeyValuePath,
    KeyValueStoreInstanceCreate,
    KeyValueStoreInstanceUpdate,
    KeyValueStoreTemplateConfig,
    RedisInstanceSettings,
    VaultInstanceSettings,
)


class KeyValueStoreSchemaTests(unittest.TestCase):
    def test_ttl_seconds_requires_a_positive_integer_within_one_year(self):
        self.assertEqual(KeyValueOperationOptions(ttlSeconds=1).ttl_seconds, 1)
        self.assertEqual(
            KeyValueOperationOptions(ttlSeconds=31_536_000).ttl_seconds,
            31_536_000,
        )
        for value in (0, -1, 31_536_001, 1.5, True):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                KeyValueOperationOptions(ttlSeconds=value)

    def test_loopback_http_requires_explicit_opt_in(self):
        with self.assertRaises(ValidationError):
            ConsulInstanceSettings(baseUrl="http://127.0.0.1:8500")

        settings = ConsulInstanceSettings(
            baseUrl="http://127.0.0.1:8500", allowHttpLoopback=True
        )
        self.assertEqual(settings.base_url, "http://127.0.0.1:8500")

    def test_non_loopback_http_is_rejected_even_with_opt_in(self):
        with self.assertRaises(ValidationError):
            ConsulInstanceSettings(
                baseUrl="http://192.0.2.10:8500", allowHttpLoopback=True
            )

    def test_consul_endpoint_rejects_hostnames_credentials_and_paths(self):
        for value in (
            "https://consul.example:8501",
            "https://user:password@192.0.2.10:8501",
            "https://192.0.2.10:8501/prefix",
        ):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                ConsulInstanceSettings(baseUrl=value)

    def test_paths_reject_traversal_and_preserve_stable_ids(self):
        path_id = uuid4()
        path = KeyValuePath(id=path_id, name="development", basePath="apps/orders")

        self.assertEqual(path.id, path_id)
        self.assertEqual(path.base_path, "apps/orders")
        for value in ("../secrets", "apps/../secrets", "/etc"):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                KeyValuePath(id=uuid4(), name="unsafe", basePath=value)

    def test_paths_reject_encoded_delimiters_urls_and_windows_paths(self):
        invalid_values = (
            "apps/%2e%2e/secrets",
            "apps/%252e%252e/secrets",
            "apps%2fsecrets",
            "https://provider.example/secrets",
            "C:/secrets",
            r"C:\secrets",
            r"apps\secrets",
        )
        for value in invalid_values:
            with self.subTest(value=value), self.assertRaises(ValidationError):
                KeyValuePath(id=uuid4(), name="unsafe", basePath=value)

        path = KeyValuePath(id=uuid4(), name="unicode", basePath="teams/東京")
        self.assertEqual(path.base_path, "teams/東京")

    def test_operations_reject_missing_or_traversal_keys(self):
        instance_id = uuid4()
        with self.assertRaises(ValidationError):
            KeyValueOperationRequest(instanceId=instance_id, operation="get")

        for key in ("../secret", "safe/../../secret", "/absolute"):
            with self.subTest(key=key), self.assertRaises(ValidationError):
                KeyValueOperationRequest(
                    instanceId=instance_id, operation="get", key=key
                )

    def test_operations_reject_encoded_delimiters_urls_and_windows_paths(self):
        for key in (
            "apps/%2e%2e/secrets",
            "apps/%252e%252e/secrets",
            "apps%2fsecrets",
            "https://provider.example/secrets",
            "C:/secrets",
            r"C:\secrets",
            r"apps\secrets",
        ):
            with self.subTest(key=key), self.assertRaises(ValidationError):
                KeyValueOperationRequest(instanceId=uuid4(), operation="get", key=key)

        for prefix in ("apps/%2e%2e/secrets", "apps%2fsecrets", r"apps\secrets"):
            with self.subTest(prefix=prefix), self.assertRaises(ValidationError):
                KeyValueOperationRequest(
                    instanceId=uuid4(),
                    operation="list",
                    options={"prefix": prefix},
                )

    def test_redis_configuration_is_validated_with_supported_operations(self):
        with self.assertRaises(ValidationError):
            KeyValueStoreInstanceCreate(
                workspaceId=uuid4(),
                providerId="redis",
                displayName="Redis",
                consul={"baseUrl": "https://192.0.2.10:8501"},
            )

        settings = RedisInstanceSettings(
            host="[2001:db8::10]",
            port=6380,
            database=4,
            username="yaata-user",
            tls=True,
        )
        self.assertEqual(settings.host, "2001:db8::10")
        self.assertEqual(settings.database, 4)
        for invalid_settings in (
            {"host": "redis.internal"},
            {"host": "0.0.0.0"},
            {"host": "192.0.2.10", "tls": False},
            {"host": "192.0.2.10", "port": 0},
            {"host": "192.0.2.10", "database": 16},
            {"host": "192.0.2.10", "username": "invalid user"},
        ):
            with self.subTest(settings=invalid_settings), self.assertRaises(
                ValidationError
            ):
                RedisInstanceSettings.model_validate(invalid_settings)

        loopback = RedisInstanceSettings(
            host="127.0.0.1", tls=False, allowInsecureLoopback=True
        )
        self.assertTrue(loopback.allow_insecure_loopback)

        request = KeyValueStoreInstanceCreate(
            workspaceId=uuid4(),
            providerId="redis",
            displayName="Redis",
            storeKind="kv",
            redis=settings,
            credential="redis-password",
            operations=["get", "list"],
        )
        self.assertEqual(request.redis.host, "2001:db8::10")
        self.assertEqual(
            request.operations, [KeyValueOperation.GET, KeyValueOperation.LIST]
        )
        with self.assertRaises(ValidationError):
            KeyValueStoreInstanceCreate(
                workspaceId=uuid4(),
                providerId="redis",
                displayName="Redis",
                storeKind="secret",
                redis=settings,
            )

    def test_redis_templates_can_reference_password_and_grant_supported_operations(
        self,
    ):
        user_id = uuid4()
        template = KeyValueStoreTemplateConfig(
            id="redis-dev",
            providerId="redis",
            displayName="Development Redis",
            storeKind="kv",
            workspaceId=uuid4(),
            allowedUserIds=[user_id],
            permissions={user_id: ["get", "list"]},
            redis={"host": "192.0.2.10", "tls": True},
            passwordEnv="REDIS_PASSWORD",
        )
        self.assertEqual(template.redis.host, "192.0.2.10")
        self.assertEqual(template.password_env, "REDIS_PASSWORD")
        self.assertEqual(
            template.permissions[user_id],
            [KeyValueOperation.GET, KeyValueOperation.LIST],
        )

        request = KeyValueOperationRequest(
            instanceId=uuid4(),
            operation=KeyValueOperation.SET,
            key="service/url",
            value="https://service.example",
        )
        self.assertEqual(request.value, "https://service.example")

    def test_vault_compatible_settings_require_safe_https_and_secret_kind(self):
        settings = VaultInstanceSettings(
            baseUrl="https://192.0.2.10:8200", mount="kv/apps", kvVersion=2
        )
        self.assertEqual(settings.kv_version, 2)
        self.assertEqual(settings.mount, "kv/apps")

        with self.assertRaises(ValidationError):
            VaultInstanceSettings(baseUrl="http://192.0.2.10:8200")
        with self.assertRaises(ValidationError):
            VaultInstanceSettings(baseUrl="https://vault.example:8200")
        with self.assertRaises(ValidationError):
            VaultInstanceSettings(baseUrl="https://192.0.2.10:8200", mount="../unsafe")

        with self.assertRaises(ValidationError):
            KeyValueStoreInstanceCreate(
                workspaceId=uuid4(),
                providerId="vault",
                displayName="Vault",
                storeKind="kv",
                vault={"baseUrl": "https://192.0.2.10:8200"},
            )

        valid = KeyValueStoreInstanceCreate(
            workspaceId=uuid4(),
            providerId="openbao",
            displayName="OpenBao",
            storeKind="secret",
            vault={"baseUrl": "https://192.0.2.10:8200", "kvVersion": 1},
            credential="token",
        )
        self.assertEqual(valid.provider_id, "openbao")

    def test_empty_update_credential_keeps_existing_credential_unless_replaced(self):
        update = KeyValueStoreInstanceUpdate(
            displayName="Consul",
            credential="",
            operations=["get"],
            paths=[],
        )
        self.assertEqual(update.credential, "")
        self.assertFalse(update.replace_credential)

        for credential, replace_credential in (("new-token", False), ("", True)):
            with self.subTest(credential=credential, replace=replace_credential):
                with self.assertRaises(ValidationError):
                    KeyValueStoreInstanceUpdate(
                        displayName="Consul",
                        credential=credential,
                        replaceCredential=replace_credential,
                        operations=["get"],
                        paths=[],
                    )


if __name__ == "__main__":
    unittest.main()
