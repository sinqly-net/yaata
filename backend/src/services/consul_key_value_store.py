import base64
import binascii
import json
from asyncio import Semaphore
from typing import Optional, Tuple
from urllib.parse import quote

import httpx

from schemas.key_value_store import (
    KeyValueEncoding,
    KeyValueOperationOptions,
    KeyValueOperationResult,
    KeyValueStoreKind,
    KeyValueStoreCapabilities,
)
from services.key_value_store import KeyValueStoreError

MAX_RESPONSE_BYTES = 1024 * 1024
MAX_VALUE_BYTES = 512 * 1024


class ConsulKeyValueStoreAdapter:
    provider_id = "consul"

    def __init__(
        self,
        settings,
        token: Optional[str] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        client: Optional[httpx.AsyncClient] = None,
        limiter: Optional[Semaphore] = None,
    ):
        self.settings = settings
        self.token = token
        self.transport = transport
        self.client = client
        self.limiter = limiter
        self.capabilities = KeyValueStoreCapabilities(
            get=True,
            set=True,
            delete=True,
            exists=True,
            list=False,
            health=True,
            ttl=False,
            versions=False,
            conditionalWrite=True,
            binaryValues=True,
            storeKind=KeyValueStoreKind.KV,
        )

    def _query(self) -> dict:
        values = {}
        if self.settings.datacenter:
            values["dc"] = self.settings.datacenter
        if self.settings.namespace:
            values["ns"] = self.settings.namespace
        return values

    def _headers(self) -> dict:
        headers = {}
        if self.token:
            headers["X-Consul-Token"] = self.token
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict] = None,
        content: Optional[bytes] = None,
        allow_not_found: bool = False,
    ) -> Tuple[int, bytes]:
        url = f"{self.settings.base_url}{path}"
        query = self._query()
        query.update(params or {})
        try:
            if self.client is not None:
                if self.limiter is not None:
                    async with self.limiter:
                        return await self._request_with_client(
                            self.client,
                            method,
                            url,
                            query,
                            content,
                            allow_not_found,
                        )
                return await self._request_with_client(
                    self.client, method, url, query, content, allow_not_found
                )

            async with httpx.AsyncClient(
                timeout=httpx.Timeout(self.settings.timeout_seconds),
                limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
                verify=True,
                trust_env=False,
                follow_redirects=False,
                transport=self.transport,
            ) as client:
                return await self._request_with_client(
                    client, method, url, query, content, allow_not_found
                )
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

    async def _request_with_client(
        self,
        client: httpx.AsyncClient,
        method: str,
        url: str,
        query: dict,
        content: Optional[bytes],
        allow_not_found: bool,
    ) -> Tuple[int, bytes]:
        async with client.stream(
            method,
            url,
            params=query,
            headers=self._headers(),
            content=content,
            timeout=httpx.Timeout(self.settings.timeout_seconds),
        ) as response:
            if response.status_code == 404 and allow_not_found:
                return response.status_code, b""
            if response.status_code in {401, 403}:
                raise KeyValueStoreError(
                    "provider_forbidden",
                    "The provider rejected the configured credentials or permissions.",
                    403,
                )
            if response.status_code == 409:
                raise KeyValueStoreError(
                    "conflict", "The provider rejected the conditional write.", 409
                )
            if response.status_code == 429:
                raise KeyValueStoreError(
                    "rate_limited", "The provider rate limit was reached.", 429
                )
            if response.status_code < 200 or response.status_code >= 300:
                raise KeyValueStoreError(
                    "provider_unavailable",
                    "The provider could not complete the operation.",
                    502,
                )
            content_length = response.headers.get("content-length")
            if content_length:
                try:
                    too_large = int(content_length) > MAX_RESPONSE_BYTES
                except ValueError as error:
                    raise KeyValueStoreError(
                        "provider_response_invalid",
                        "The provider returned an invalid response length.",
                        502,
                    ) from error
                if too_large:
                    raise KeyValueStoreError(
                        "provider_response_too_large",
                        "The provider response exceeds the configured limit.",
                        502,
                    )
            chunks = bytearray()
            async for chunk in response.aiter_bytes():
                chunks.extend(chunk)
                if len(chunks) > MAX_RESPONSE_BYTES:
                    raise KeyValueStoreError(
                        "provider_response_too_large",
                        "The provider response exceeds the configured limit.",
                        502,
                    )
            return response.status_code, bytes(chunks)

    @staticmethod
    def _validate_options(
        options: KeyValueOperationOptions, *, allow_if_version: bool = False
    ) -> None:
        if options.ttl_seconds is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "Consul KV does not support TTL through this adapter.",
                501,
            )
        if options.content_type is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "Consul KV does not persist content-type metadata.",
                501,
            )
        if options.version is not None:
            raise KeyValueStoreError(
                "unsupported_operation",
                "Consul does not provide historical KV reads.",
                501,
            )
        if options.if_version is not None and not allow_if_version:
            raise KeyValueStoreError(
                "unsupported_operation",
                "ifVersion is supported only for Consul KV writes.",
                501,
            )
        if any(
            value is not None
            for value in (options.prefix, options.cursor, options.limit)
        ):
            raise KeyValueStoreError(
                "unsupported_operation",
                "Consul listing is disabled because it does not provide safe pagination.",
                501,
            )

    @staticmethod
    def _key_path(key: str) -> str:
        if not key or key.startswith("/") or "\x00" in key:
            raise KeyValueStoreError(
                "invalid_request", "A relative key is required.", 400
            )
        if any(segment in {".", ".."} for segment in key.split("/")):
            raise KeyValueStoreError(
                "invalid_request", "The key contains an invalid path segment.", 400
            )
        if len(key.encode("utf-8")) > 512:
            raise KeyValueStoreError(
                "invalid_request", "The key exceeds the 512-byte limit.", 400
            )
        return "/v1/kv/" + quote(key, safe="/")

    async def health(self):
        _, body = await self._request("GET", "/v1/status/leader")
        leader = body.decode("utf-8", errors="replace").strip().strip('"')
        return KeyValueOperationResult(healthy=bool(leader))

    async def get(self, key: str, options: KeyValueOperationOptions):
        self._validate_options(options)
        status, body = await self._request(
            "GET", self._key_path(key), allow_not_found=True
        )
        if status == 404:
            return KeyValueOperationResult(found=False)
        try:
            entries = json.loads(body)
            entry = entries[0] if isinstance(entries, list) and entries else None
            if not isinstance(entry, dict):
                raise ValueError("Invalid Consul response")
            encoded = entry.get("Value")
            raw_value = (
                b"" if encoded is None else base64.b64decode(encoded, validate=True)
            )
            if len(raw_value) > MAX_VALUE_BYTES:
                raise KeyValueStoreError(
                    "value_too_large",
                    "The provider value exceeds the 512 KiB limit.",
                    413,
                )
            encoding = options.encoding
            value = (
                base64.b64encode(raw_value).decode("ascii")
                if encoding == KeyValueEncoding.BASE64
                else raw_value.decode("utf-8")
            )
            version = (
                str(entry["ModifyIndex"])
                if entry.get("ModifyIndex") is not None
                else None
            )
        except (
            ValueError,
            KeyError,
            TypeError,
            binascii.Error,
            UnicodeDecodeError,
        ) as error:
            raise KeyValueStoreError(
                "provider_response_invalid",
                "The provider returned an invalid value.",
                502,
            ) from error
        return KeyValueOperationResult(
            found=True, value=value, encoding=encoding, version=version
        )

    async def set(self, key: str, value: str, options: KeyValueOperationOptions):
        self._validate_options(options, allow_if_version=True)
        try:
            content = (
                base64.b64decode(value, validate=True)
                if options.encoding == KeyValueEncoding.BASE64
                else value.encode("utf-8")
            )
        except (binascii.Error, ValueError) as error:
            raise KeyValueStoreError(
                "invalid_request", "The value is not valid base64 data.", 400
            ) from error
        if len(content) > MAX_VALUE_BYTES:
            raise KeyValueStoreError(
                "value_too_large", "The value exceeds the 512 KiB limit.", 413
            )
        params = {}
        if options.if_version is not None:
            params["cas"] = options.if_version
        _, body = await self._request(
            "PUT", self._key_path(key), params=params, content=content
        )
        result = body.strip().lower()
        if result == b"false":
            raise KeyValueStoreError(
                "conflict", "The key changed before the conditional write.", 409
            )
        if result != b"true":
            raise KeyValueStoreError(
                "provider_response_invalid",
                "The provider returned an invalid write result.",
                502,
            )
        return KeyValueOperationResult()

    async def delete(self, key: str, options: KeyValueOperationOptions):
        self._validate_options(options)
        _, body = await self._request("DELETE", self._key_path(key))
        if body.strip().lower() not in {b"true", b"false"}:
            raise KeyValueStoreError(
                "provider_response_invalid",
                "The provider returned an invalid delete result.",
                502,
            )
        return KeyValueOperationResult(deleted=body.strip().lower() == b"true")

    async def exists(self, key: str, options: KeyValueOperationOptions):
        result = await self.get(key, options)
        return KeyValueOperationResult(exists=result.found)

    async def list(self, prefix, cursor, limit):
        raise KeyValueStoreError(
            "unsupported_operation",
            "Consul KV listing is not paginated and is disabled by this adapter.",
            501,
        )
