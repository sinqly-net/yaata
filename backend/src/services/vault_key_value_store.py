import base64
import binascii
from asyncio import Semaphore
from typing import Optional, Tuple
from urllib.parse import quote

import httpx

from schemas.key_value_store import (
    KeyValueEncoding,
    KeyValueOperationOptions,
    KeyValueOperationResult,
    KeyValueStoreCapabilities,
    KeyValueStoreKind,
    VaultInstanceSettings,
)
from services.key_value_store import KeyValueStoreError

MAX_RESPONSE_BYTES = 1024 * 1024
MAX_VALUE_BYTES = 512 * 1024


class VaultKeyValueStoreAdapter:
    """HTTP adapter for Vault-compatible KV v1/v2 endpoints (Vault and OpenBao)."""

    provider_id = "vault"

    def __init__(
        self,
        settings: VaultInstanceSettings,
        token: Optional[str] = None,
        *,
        provider_id: str = "vault",
        transport: Optional[httpx.AsyncBaseTransport] = None,
        client: Optional[httpx.AsyncClient] = None,
        limiter: Optional[Semaphore] = None,
    ):
        self.settings = settings
        self.token = token
        self.provider_id = provider_id
        self.transport = transport
        self.client = client
        self.limiter = limiter
        versioned = settings.kv_version == 2
        self.capabilities = KeyValueStoreCapabilities(
            get=True,
            set=True,
            delete=True,
            exists=True,
            list=False,
            health=True,
            ttl=False,
            versions=versioned,
            conditionalWrite=versioned,
            binaryValues=True,
            storeKind=KeyValueStoreKind.SECRET,
        )

    def _headers(self) -> dict:
        headers = {}
        if self.token:
            headers["X-Vault-Token"] = self.token
        if self.settings.namespace:
            headers["X-Vault-Namespace"] = self.settings.namespace
        return headers

    def _key_path(self, key: str, *, metadata: bool = False) -> str:
        encoded_mount = quote(self.settings.mount, safe="/")
        encoded_key = quote(key, safe="/")
        if self.settings.kv_version == 2:
            section = "metadata" if metadata else "data"
            return f"/v1/{encoded_mount}/{section}/{encoded_key}"
        if metadata:
            raise KeyValueStoreError(
                "unsupported_operation",
                "This operation is not supported by KV v1.",
                501,
            )
        return f"/v1/{encoded_mount}/{encoded_key}"

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict] = None,
        json_body: Optional[dict] = None,
        allow_not_found: bool = False,
        accept_statuses: frozenset[int] = frozenset(),
    ) -> Tuple[int, bytes]:
        try:
            if self.client is not None:
                if self.limiter is not None:
                    async with self.limiter:
                        response = await self.client.request(
                            method,
                            f"{self.settings.base_url}{path}",
                            params=params,
                            json=json_body,
                            headers=self._headers(),
                            timeout=httpx.Timeout(self.settings.timeout_seconds),
                        )
                else:
                    response = await self.client.request(
                        method,
                        f"{self.settings.base_url}{path}",
                        params=params,
                        json=json_body,
                        headers=self._headers(),
                        timeout=httpx.Timeout(self.settings.timeout_seconds),
                    )
            else:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(self.settings.timeout_seconds),
                    limits=httpx.Limits(
                        max_connections=10, max_keepalive_connections=5
                    ),
                    verify=True,
                    trust_env=False,
                    follow_redirects=False,
                    transport=self.transport,
                ) as client:
                    response = await client.request(
                        method,
                        f"{self.settings.base_url}{path}",
                        params=params,
                        json=json_body,
                        headers=self._headers(),
                    )
            if len(response.content) > MAX_RESPONSE_BYTES:
                raise KeyValueStoreError(
                    "response_too_large",
                    "The provider response exceeded the size limit.",
                    502,
                )
            if response.status_code in accept_statuses:
                return response.status_code, response.content
            if response.status_code == 404 and allow_not_found:
                return response.status_code, response.content
            if response.status_code == 404:
                raise KeyValueStoreError(
                    "not_found", "The requested key was not found.", 404
                )
            if response.status_code in {401, 403}:
                raise KeyValueStoreError(
                    "forbidden", "The provider denied this operation.", 403
                )
            if response.status_code == 409:
                raise KeyValueStoreError(
                    "conflict", "The secret changed before the write.", 409
                )
            if response.status_code == 429:
                if (
                    json_body
                    and "options" in json_body
                    and b"check-and-set" in response.content.lower()
                ):
                    raise KeyValueStoreError(
                        "conflict", "The secret changed before the write.", 409
                    )
                raise KeyValueStoreError(
                    "rate_limited", "The provider rate limit was reached.", 429
                )
            if (
                response.status_code == 400
                and json_body
                and "options" in json_body
                and b"check-and-set" in response.content.lower()
            ):
                raise KeyValueStoreError(
                    "conflict", "The secret changed before the write.", 409
                )
            if response.status_code >= 500:
                raise KeyValueStoreError(
                    "provider_unavailable", "The provider is unavailable.", 502
                )
            if response.status_code >= 400:
                raise KeyValueStoreError(
                    "invalid_request", "The provider rejected the operation.", 400
                )
            return response.status_code, response.content
        except KeyValueStoreError:
            raise
        except httpx.TimeoutException as error:
            raise KeyValueStoreError(
                "timeout", "The provider operation timed out.", 504
            ) from error
        except httpx.HTTPError as error:
            raise KeyValueStoreError(
                "provider_unavailable", "The provider is unavailable.", 502
            ) from error

    @staticmethod
    def _json(content: bytes) -> dict:
        if not content:
            return {}
        try:
            import json

            value = json.loads(content)
        except (ValueError, UnicodeDecodeError) as error:
            raise KeyValueStoreError(
                "provider_error", "The provider returned an invalid response.", 502
            ) from error
        if not isinstance(value, dict):
            raise KeyValueStoreError(
                "provider_error", "The provider returned an invalid response.", 502
            )
        return value

    async def health(self) -> KeyValueOperationResult:
        try:
            status, body = await self._request(
                "GET",
                "/v1/sys/health",
                accept_statuses=frozenset({429, 472, 473, 501, 503}),
            )
            data = self._json(body)
            healthy = status in {200, 429, 472, 473} and data.get("sealed") is False
            return KeyValueOperationResult(healthy=healthy)
        except KeyValueStoreError as error:
            if error.code == "provider_unavailable":
                return KeyValueOperationResult(healthy=False)
            raise

    def _version_query(self, options: KeyValueOperationOptions) -> dict:
        if options.version is None:
            return {}
        if self.settings.kv_version != 2 or not options.version.isdigit():
            raise KeyValueStoreError(
                "invalid_request", "A numeric version is supported only by KV v2.", 400
            )
        return {"version": options.version}

    async def get(
        self, key: str, options: KeyValueOperationOptions
    ) -> KeyValueOperationResult:
        if options.if_version is not None or options.ttl_seconds is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "The requested condition is not supported for reads.",
                501,
            )
        status, body = await self._request(
            "GET",
            self._key_path(key),
            params=self._version_query(options),
            allow_not_found=True,
        )
        if status == 404:
            return KeyValueOperationResult(found=False)
        payload = self._json(body)
        data = payload.get("data")
        if self.settings.kv_version == 2:
            metadata = data.get("metadata", {}) if isinstance(data, dict) else {}
            data = data.get("data") if isinstance(data, dict) else None
        else:
            metadata = {}
        if not isinstance(data, dict) or not isinstance(data.get("value"), str):
            return KeyValueOperationResult(found=False)
        value = data["value"]
        try:
            if data.get("__yaata_encoding") == "base64":
                encoded = base64.b64decode(value, validate=True)
                value = (
                    encoded.decode("utf-8", errors="strict")
                    if options.encoding == KeyValueEncoding.UTF8
                    else value
                )
                output = value if options.encoding == KeyValueEncoding.BASE64 else value
            else:
                encoded = value.encode("utf-8")
                output = (
                    base64.b64encode(encoded).decode("ascii")
                    if options.encoding == KeyValueEncoding.BASE64
                    else value
                )
            if len(encoded) > MAX_VALUE_BYTES:
                raise KeyValueStoreError(
                    "value_too_large",
                    "The provider value exceeded the size limit.",
                    502,
                )
        except (UnicodeEncodeError, binascii.Error, ValueError) as error:
            raise KeyValueStoreError(
                "provider_error", "The provider value is not valid UTF-8.", 502
            ) from error
        version = metadata.get("version")
        return KeyValueOperationResult(
            found=True,
            value=output,
            encoding=options.encoding,
            version=str(version) if version is not None else None,
        )

    async def set(
        self, key: str, value: str, options: KeyValueOperationOptions
    ) -> KeyValueOperationResult:
        if options.version is not None or options.ttl_seconds is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "The requested write option is not supported.",
                501,
            )
        try:
            raw_value = (
                base64.b64decode(value, validate=True)
                if options.encoding == KeyValueEncoding.BASE64
                else value.encode("utf-8")
            )
        except (binascii.Error, ValueError, UnicodeEncodeError) as error:
            raise KeyValueStoreError(
                "invalid_request", "The value encoding is invalid.", 400
            ) from error
        if len(raw_value) > MAX_VALUE_BYTES:
            raise KeyValueStoreError(
                "invalid_request", "The value exceeds the configured size limit.", 413
            )
        if self.settings.kv_version == 1 and options.if_version is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "Conditional writes are not supported by KV v1.",
                501,
            )
        if options.encoding == KeyValueEncoding.BASE64:
            stored_value = value
            metadata = {"__yaata_encoding": "base64"}
        else:
            stored_value = raw_value.decode("utf-8", errors="strict")
            metadata = {}
        body = {"value": stored_value, **metadata}
        if self.settings.kv_version == 2:
            body = {"data": body}
            if options.if_version is not None:
                body["options"] = {"cas": int(options.if_version)}
        _, response = await self._request(
            "POST" if self.settings.kv_version == 2 else "PUT",
            self._key_path(key),
            json_body=body,
        )
        response_data = self._json(response).get("data", {})
        version = (
            response_data.get("version") if isinstance(response_data, dict) else None
        )
        return KeyValueOperationResult(
            found=True,
            exists=True,
            version=str(version) if version is not None else None,
        )

    async def delete(
        self, key: str, options: KeyValueOperationOptions
    ) -> KeyValueOperationResult:
        if (
            options.version is not None
            or options.if_version is not None
            or options.ttl_seconds is not None
        ):
            raise KeyValueStoreError(
                "unsupported_operation",
                "Versioned delete is not supported by the common contract.",
                501,
            )
        method = "DELETE"
        status, _ = await self._request(
            method, self._key_path(key), allow_not_found=True
        )
        return KeyValueOperationResult(deleted=status != 404)

    async def exists(
        self, key: str, options: KeyValueOperationOptions
    ) -> KeyValueOperationResult:
        if (
            options.version is not None
            or options.if_version is not None
            or options.ttl_seconds is not None
        ):
            raise KeyValueStoreError(
                "unsupported_operation",
                "The requested condition is not supported for existence checks.",
                501,
            )
        status, _ = await self._request(
            "GET", self._key_path(key), allow_not_found=True
        )
        return KeyValueOperationResult(exists=status != 404)

    async def list(
        self, prefix: str, cursor: Optional[str], limit: int
    ) -> KeyValueOperationResult:
        raise KeyValueStoreError(
            "unsupported_operation",
            "Listing is not enabled for this Vault KV adapter.",
            501,
        )
