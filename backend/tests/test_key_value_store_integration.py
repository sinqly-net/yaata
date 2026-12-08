import os
import subprocess
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx

from config import config
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueEncoding,
    KeyValueOperationOptions,
    VaultInstanceSettings,
)
from services.key_value_store import (
    KeyValueStoreError,
    KeyValueStoreRegistry,
)

RUN_INTEGRATION = os.environ.get("RUN_KV_STORE_INTEGRATION") == "1"
ROOT_TOKEN = "yaata-kv-test-root"
CONSUL_IMAGE = "hashicorp/consul:1.21.3"
VAULT_IMAGE = "hashicorp/vault:1.19.0"
OPENBAO_IMAGE = "openbao/openbao:2.2.0"


@unittest.skipUnless(
    RUN_INTEGRATION,
    "Set RUN_KV_STORE_INTEGRATION=1 to start isolated local provider containers.",
)
class KeyValueStoreDockerIntegrationTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.containers = []
        suffix = uuid4().hex[:12]
        try:
            cls.consul_url = cls._start_container(
                f"yaata-kv-consul-{suffix}",
                CONSUL_IMAGE,
                8500,
                ["agent", "-dev", "-client=0.0.0.0"],
                "/v1/status/leader",
            )
            cls.vault_url = cls._start_container(
                f"yaata-kv-vault-{suffix}",
                VAULT_IMAGE,
                8200,
                [
                    "server",
                    "-dev",
                    "-dev-listen-address=0.0.0.0:8200",
                    f"-dev-root-token-id={ROOT_TOKEN}",
                ],
                "/v1/sys/health",
            )
            cls.openbao_url = cls._start_container(
                f"yaata-kv-openbao-{suffix}",
                OPENBAO_IMAGE,
                8200,
                [
                    "server",
                    "-dev",
                    "-dev-listen-address=0.0.0.0:8200",
                    f"-dev-root-token-id={ROOT_TOKEN}",
                ],
                "/v1/sys/health",
            )
            cls._enable_kv_v1(cls.vault_url)
            cls._enable_kv_v1(cls.openbao_url)
        except Exception:
            cls._stop_containers()
            raise

    @classmethod
    def tearDownClass(cls):
        cls._stop_containers()

    @classmethod
    def _start_container(cls, name, image, container_port, command, ready_path):
        result = subprocess.run(
            [
                "docker",
                "run",
                "--detach",
                "--rm",
                "--name",
                name,
                "--label",
                "yaata.kv-store.integration-test=true",
                "--publish",
                f"127.0.0.1::{container_port}/tcp",
                image,
                *command,
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=90,
        )
        container_id = result.stdout.strip()
        cls.containers.append(container_id)
        port_result = subprocess.run(
            ["docker", "port", container_id, f"{container_port}/tcp"],
            check=True,
            capture_output=True,
            text=True,
            timeout=15,
        )
        host_port = int(port_result.stdout.strip().rsplit(":", maxsplit=1)[1])
        base_url = f"http://127.0.0.1:{host_port}"

        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            try:
                response = httpx.get(
                    f"{base_url}{ready_path}", timeout=1, trust_env=False
                )
                if response.status_code < 500:
                    return base_url
            except httpx.HTTPError:
                pass
            time.sleep(0.25)
        raise RuntimeError(
            f"The isolated provider container {name} did not become ready."
        )

    @classmethod
    def _enable_kv_v1(cls, base_url):
        response = httpx.post(
            f"{base_url}/v1/sys/mounts/kv-v1",
            headers={"X-Vault-Token": ROOT_TOKEN},
            json={"type": "kv", "options": {"version": "1"}},
            timeout=5,
            trust_env=False,
        )
        if response.status_code not in {200, 204}:
            raise RuntimeError("Could not prepare an isolated KV v1 test mount.")

    @classmethod
    def _stop_containers(cls):
        for container_id in reversed(getattr(cls, "containers", [])):
            subprocess.run(
                ["docker", "rm", "--force", container_id],
                check=False,
                capture_output=True,
                text=True,
                timeout=30,
            )
        cls.containers = []

    async def _exercise_adapter(self, provider_id, settings, token):
        registry = KeyValueStoreRegistry()
        try:
            with patch.object(
                config, "key_value_store_allowed_networks", ["127.0.0.0/8"]
            ):
                adapter = await registry.create_adapter(
                    provider_id,
                    settings,
                    token,
                    connection_key=f"integration-{provider_id}-{uuid4()}",
                )

            self.assertTrue((await adapter.health()).healthy)
            key = f"yaata-integration/{uuid4().hex}"
            options = KeyValueOperationOptions()
            self.assertFalse((await adapter.get(key, options)).found)
            self.assertFalse((await adapter.exists(key, options)).exists)

            first_value = "Grüße aus YAATA 🔒"
            await adapter.set(key, first_value, options)
            first = await adapter.get(key, options)
            self.assertTrue(first.found)
            self.assertEqual(first.value, first_value)
            if provider_id == "consul" or settings.kv_version == 2:
                self.assertIsNotNone(first.version)
            else:
                self.assertIsNone(first.version)

            binary_value = "/wA="
            binary_options = KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64)
            await adapter.set(f"{key}/binary", binary_value, binary_options)
            binary = await adapter.get(f"{key}/binary", binary_options)
            self.assertTrue(binary.found)
            self.assertEqual(binary.value, binary_value)

            if provider_id == "consul" or settings.kv_version == 2:
                await adapter.set(
                    key,
                    "updated",
                    KeyValueOperationOptions(ifVersion=first.version),
                )
                current = await adapter.get(key, options)
                self.assertEqual(current.value, "updated")
                self.assertNotEqual(current.version, first.version)
                with self.assertRaises(KeyValueStoreError) as conflict:
                    await adapter.set(
                        key,
                        "stale write",
                        KeyValueOperationOptions(ifVersion=first.version),
                    )
                self.assertEqual(conflict.exception.code, "conflict")
            else:
                with self.assertRaises(KeyValueStoreError) as unsupported_cas:
                    await adapter.set(
                        key,
                        "must not overwrite",
                        KeyValueOperationOptions(ifVersion="1"),
                    )
                self.assertEqual(
                    unsupported_cas.exception.code, "unsupported_operation"
                )

            if provider_id in {"vault", "openbao"} and settings.kv_version == 2:
                historical = await adapter.get(
                    key, KeyValueOperationOptions(version="1")
                )
                self.assertEqual(historical.value, first_value)
            else:
                with self.assertRaises(KeyValueStoreError):
                    await adapter.get(key, KeyValueOperationOptions(version="1"))

            with self.assertRaises(KeyValueStoreError):
                await adapter.set(
                    key, "unsupported", KeyValueOperationOptions(ttlSeconds=60)
                )
            with self.assertRaises(KeyValueStoreError):
                await adapter.list(key, None, 10)

            deleted = await adapter.delete(key, options)
            self.assertTrue(deleted.deleted)
            self.assertFalse((await adapter.exists(key, options)).exists)
            if provider_id in {"vault", "openbao"} and settings.kv_version == 2:
                historical_after_delete = await adapter.get(
                    key, KeyValueOperationOptions(version="1")
                )
                self.assertEqual(historical_after_delete.value, first_value)
        finally:
            await registry.close()

    async def _assert_invalid_token_is_denied(self, provider_id, settings, key):
        registry = KeyValueStoreRegistry()
        try:
            with patch.object(
                config, "key_value_store_allowed_networks", ["127.0.0.0/8"]
            ):
                adapter = await registry.create_adapter(
                    provider_id,
                    settings,
                    "invalid-integration-token",
                    connection_key=f"integration-invalid-{provider_id}-{uuid4()}",
                )
            with self.assertRaises(KeyValueStoreError) as error:
                await adapter.get(key, KeyValueOperationOptions())
            self.assertEqual(error.exception.code, "forbidden")
            self.assertNotIn("invalid-integration-token", str(error.exception))
        finally:
            await registry.close()

    async def test_consul_1_21_3(self):
        settings = ConsulInstanceSettings(
            baseUrl=self.consul_url, allowHttpLoopback=True, timeoutSeconds=3
        )
        await self._exercise_adapter("consul", settings, None)

    async def _test_vault_compatible_provider(self, provider_id, base_url):
        for version in (1, 2):
            with self.subTest(provider=provider_id, kv_version=version):
                settings = VaultInstanceSettings(
                    baseUrl=base_url,
                    mount="kv-v1" if version == 1 else "secret",
                    kvVersion=version,
                    allowHttpLoopback=True,
                    timeoutSeconds=3,
                )
                await self._exercise_adapter(provider_id, settings, ROOT_TOKEN)
                await self._assert_invalid_token_is_denied(
                    provider_id,
                    settings,
                    f"yaata-integration/{uuid4().hex}",
                )

    async def test_hashicorp_vault_1_19_0_kv_v1_and_v2(self):
        await self._test_vault_compatible_provider("vault", self.vault_url)

    async def test_openbao_2_2_0_kv_v1_and_v2(self):
        await self._test_vault_compatible_provider("openbao", self.openbao_url)


if __name__ == "__main__":
    unittest.main()
