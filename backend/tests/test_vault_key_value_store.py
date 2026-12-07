import json
import unittest

import httpx

from schemas.key_value_store import (
    KeyValueEncoding,
    KeyValueOperationOptions,
    VaultInstanceSettings,
)
from services.key_value_store import KeyValueStoreError
from services.vault_key_value_store import VaultKeyValueStoreAdapter


class VaultKeyValueStoreAdapterTests(unittest.IsolatedAsyncioTestCase):
    def settings(self, version=2):
        return VaultInstanceSettings(
            baseUrl="https://192.0.2.10:8200",
            mount="secret",
            kvVersion=version,
            namespace="team-a",
        )

    async def test_v2_read_uses_version_and_parses_metadata(self):
        requests = []

        async def handler(request):
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "data": {"data": {"value": "secret"}, "metadata": {"version": 4}}
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(
                self.settings(), "sensitive-token", client=client
            )
            result = await adapter.get(
                "apps/api", KeyValueOperationOptions(version="3")
            )

        self.assertEqual(result.value, "secret")
        self.assertEqual(result.version, "4")
        self.assertEqual(requests[0].url.path, "/v1/secret/data/apps/api")
        self.assertEqual(requests[0].url.params["version"], "3")
        self.assertEqual(requests[0].headers["X-Vault-Token"], "sensitive-token")
        self.assertEqual(requests[0].headers["X-Vault-Namespace"], "team-a")

    async def test_v2_write_uses_cas_and_maps_provider_conflict(self):
        requests = []

        async def handler(request):
            requests.append(request)
            return httpx.Response(
                400,
                json={
                    "errors": ["check-and-set parameter did not match current version"]
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(self.settings(), "token", client=client)
            with self.assertRaises(KeyValueStoreError) as error:
                await adapter.set(
                    "key", "value", KeyValueOperationOptions(ifVersion="5")
                )

        self.assertEqual(error.exception.code, "conflict")
        self.assertEqual(requests[0].method, "POST")
        self.assertEqual(requests[0].url.path, "/v1/secret/data/key")
        self.assertEqual(
            json.loads(requests[0].content),
            {"data": {"value": "value"}, "options": {"cas": 5}},
        )
        self.assertNotIn("token", error.exception.message)

    async def test_v1_uses_unversioned_endpoint_and_rejects_cas(self):
        requests = []

        async def handler(request):
            requests.append(request)
            return httpx.Response(204)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(
                self.settings(version=1), "token", client=client
            )
            await adapter.set("key", "value", KeyValueOperationOptions())
            with self.assertRaises(KeyValueStoreError) as error:
                await adapter.set(
                    "key", "next", KeyValueOperationOptions(ifVersion="1")
                )

        self.assertEqual(requests[0].method, "PUT")
        self.assertEqual(requests[0].url.path, "/v1/secret/key")
        self.assertEqual(json.loads(requests[0].content), {"value": "value"})
        self.assertEqual(error.exception.status_code, 501)

    async def test_base64_values_round_trip_without_utf8_assumptions(self):
        stored = {"value": "//4=", "__yaata_encoding": "base64"}

        async def handler(request):
            if request.method == "POST":
                stored.update(json.loads(request.content)["data"])
                return httpx.Response(200, json={"data": {"version": 1}})
            return httpx.Response(
                200, json={"data": {"data": stored, "metadata": {"version": 1}}}
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(self.settings(), "token", client=client)
            await adapter.set(
                "binary",
                "/w==",
                KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64),
            )
            result = await adapter.get(
                "binary", KeyValueOperationOptions(encoding=KeyValueEncoding.BASE64)
            )

        self.assertEqual(result.value, "/w==")

    async def test_http_errors_do_not_leak_provider_payload_or_token(self):
        async def handler(_request):
            return httpx.Response(
                403, json={"errors": ["token leaked in provider error"]}
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(
                self.settings(), "secret-token", client=client
            )
            with self.assertRaises(KeyValueStoreError) as error:
                await adapter.get("key", KeyValueOperationOptions())

        self.assertEqual(error.exception.code, "forbidden")
        self.assertNotIn("token", error.exception.message)

    async def test_openbao_uses_the_same_compatible_api(self):
        async def handler(request):
            self.assertEqual(request.url.path, "/v1/secret/data/key")
            return httpx.Response(
                200,
                json={"data": {"data": {"value": "ok"}, "metadata": {"version": 1}}},
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            adapter = VaultKeyValueStoreAdapter(
                self.settings(), "token", provider_id="openbao", client=client
            )
            self.assertEqual(
                (await adapter.get("key", KeyValueOperationOptions())).value, "ok"
            )


if __name__ == "__main__":
    unittest.main()
