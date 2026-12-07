import unittest
from uuid import uuid4

from pydantic import ValidationError

from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueOperation,
    KeyValueOperationRequest,
    KeyValuePath,
    KeyValueStoreInstanceCreate,
)


class KeyValueStoreSchemaTests(unittest.TestCase):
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

    def test_operations_reject_missing_or_traversal_keys(self):
        instance_id = uuid4()
        with self.assertRaises(ValidationError):
            KeyValueOperationRequest(instanceId=instance_id, operation="get")

        for key in ("../secret", "safe/../../secret", "/absolute"):
            with self.subTest(key=key), self.assertRaises(ValidationError):
                KeyValueOperationRequest(
                    instanceId=instance_id, operation="get", key=key
                )

    def test_provider_is_selected_only_from_supported_server_adapter(self):
        with self.assertRaises(ValidationError):
            KeyValueStoreInstanceCreate(
                workspaceId=uuid4(),
                providerId="redis",
                displayName="Redis",
                consul={"baseUrl": "https://192.0.2.10:8501"},
            )

        request = KeyValueOperationRequest(
            instanceId=uuid4(),
            operation=KeyValueOperation.SET,
            key="service/url",
            value="https://service.example",
        )
        self.assertEqual(request.value, "https://service.example")


if __name__ == "__main__":
    unittest.main()
