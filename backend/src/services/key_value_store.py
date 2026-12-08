import asyncio
import base64
import hashlib
import ipaddress
from dataclasses import dataclass
from typing import Any, Awaitable, Dict, List, Optional, Protocol
from urllib.parse import urlsplit
from uuid import UUID

from cryptography.fernet import Fernet, InvalidToken
import httpx

from config import config
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueOperation,
    KeyValueStoreCapabilities,
    KeyValueStoreKind,
    KeyValueStoreTemplateConfig,
    KeyValuePath,
    RedisInstanceSettings,
    VaultInstanceSettings,
    validate_relative_store_path,
)

MAX_PROVIDER_RESPONSE_BYTES = 1024 * 1024
MAX_PROVIDER_CONNECTIONS = 100
MAX_PROVIDER_KEEPALIVE_CONNECTIONS = 20
MAX_CONCURRENT_OPERATIONS_PER_INSTANCE = 10


class KeyValueStoreError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


_SAFE_ERROR_DEFINITIONS = {
    "configuration_required": (
        None,
        "The store configuration is incomplete or unavailable.",
    ),
    "configuration_error": (503, "The store configuration is unavailable."),
    "forbidden": (403, "The provider denied this operation."),
    "provider_forbidden": (403, "The provider denied this operation."),
    "invalid_request": (400, "The provider rejected the operation."),
    "not_found": (404, "The requested key was not found."),
    "unsupported_operation": (501, "This store operation is not supported."),
    "capacity_exceeded": (503, "The store service is at capacity."),
    "timeout": (504, "The provider operation timed out."),
    "provider_unavailable": (502, "The provider is unavailable."),
    "provider_response_too_large": (
        502,
        "The provider response exceeds the configured limit.",
    ),
    "response_too_large": (
        502,
        "The provider response exceeds the configured limit.",
    ),
    "provider_response_invalid": (
        502,
        "The provider returned an invalid response.",
    ),
    "provider_error": (502, "The provider returned an invalid response."),
    "conflict": (409, "The value changed before the operation could complete."),
    "rate_limited": (429, "The provider rate limit was reached."),
    "value_too_large": (413, "The value exceeds the configured limit."),
}


def sanitize_provider_error(error: KeyValueStoreError) -> KeyValueStoreError:
    if error.code == "invalid_request" and error.status_code == 413:
        return KeyValueStoreError(
            "invalid_request", "The value exceeds the configured limit.", 413
        )
    if error.code == "value_too_large" and error.status_code == 502:
        return KeyValueStoreError(
            "provider_response_too_large",
            "The provider response exceeds the configured limit.",
            502,
        )
    definition = _SAFE_ERROR_DEFINITIONS.get(error.code)
    if definition is None:
        return KeyValueStoreError(
            "provider_unavailable", "The provider is unavailable.", 502
        )
    status_code, message = definition
    if status_code is None:
        status_code = error.status_code if error.status_code in {409, 503} else 409
    code = {
        "provider_forbidden": "forbidden",
        "response_too_large": "provider_response_too_large",
        "provider_error": "provider_response_invalid",
    }.get(error.code, error.code)
    return KeyValueStoreError(code, message, status_code)


async def execute_provider_operation(
    operation: Awaitable[Any], timeout_seconds: float
) -> Any:
    try:
        return await asyncio.wait_for(operation, timeout=timeout_seconds)
    except (TimeoutError, httpx.TimeoutException):
        raise KeyValueStoreError(
            "timeout", "The provider operation timed out.", 504
        ) from None
    except KeyValueStoreError as error:
        raise sanitize_provider_error(error) from None
    except Exception:
        raise KeyValueStoreError(
            "provider_unavailable", "The provider is unavailable.", 502
        ) from None


class BoundedProviderTransport(httpx.AsyncBaseTransport):
    """Buffer only bounded, uncompressed provider responses before adapters see them."""

    def __init__(
        self,
        inner: httpx.AsyncBaseTransport,
        max_bytes: int = MAX_PROVIDER_RESPONSE_BYTES,
    ):
        self.inner = inner
        self.max_bytes = max_bytes

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        request.headers["Accept-Encoding"] = "identity"
        response = await self.inner.handle_async_request(request)
        encoding = response.headers.get("content-encoding", "identity").strip().lower()
        if encoding not in {"", "identity"}:
            await response.aclose()
            return httpx.Response(502, request=request)

        content_length = response.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) < 0 or int(content_length) > self.max_bytes:
                    await response.aclose()
                    return httpx.Response(502, request=request)
            except ValueError:
                await response.aclose()
                return httpx.Response(502, request=request)

        body = bytearray()
        try:
            if response.is_stream_consumed:
                content = response.content
                if len(content) > self.max_bytes:
                    return httpx.Response(502, request=request)
                body.extend(content)
            else:
                async for chunk in response.aiter_raw():
                    if len(body) + len(chunk) > self.max_bytes:
                        return httpx.Response(502, request=request)
                    body.extend(chunk)
            headers = httpx.Headers(response.headers)
            headers.pop("content-encoding", None)
            return httpx.Response(
                response.status_code,
                headers=headers,
                content=bytes(body),
                extensions=response.extensions,
                request=request,
            )
        finally:
            await response.aclose()

    async def aclose(self) -> None:
        await self.inner.aclose()


class KeyValueStoreAdapter(Protocol):
    capabilities: KeyValueStoreCapabilities

    async def health(self): ...

    async def get(self, key: str, options): ...

    async def set(self, key: str, value: str, options): ...

    async def delete(self, key: str, options): ...

    async def exists(self, key: str, options): ...

    async def list(self, prefix: str, cursor: Optional[str], limit: int, **kwargs): ...


@dataclass(frozen=True)
class ResolvedStoreAccess:
    settings: ConsulInstanceSettings
    token: Optional[str]
    allowed_operations: List[KeyValueOperation]
    owner: bool
    can_manage: bool
    template: Optional[KeyValueStoreTemplateConfig]
    available: bool


def _cipher() -> Fernet:
    key = config.key_value_store_encryption_key
    if not key:
        raise KeyValueStoreError(
            "configuration_required",
            "Secure credential storage is not configured on this server.",
            503,
        )
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_credential(value: Optional[str]) -> Optional[str]:
    if value is None or value == "":
        return None
    try:
        return _cipher().encrypt(value.encode("utf-8")).decode("ascii")
    except KeyValueStoreError:
        raise
    except Exception as error:
        raise KeyValueStoreError(
            "configuration_error", "The credential could not be stored securely.", 503
        ) from error


def decrypt_credential(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    try:
        return _cipher().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, UnicodeDecodeError, ValueError) as error:
        raise KeyValueStoreError(
            "configuration_error", "Stored credentials could not be decrypted.", 503
        ) from error


def validate_provider_network(settings) -> None:
    if isinstance(settings, RedisInstanceSettings):
        address = ipaddress.ip_address(settings.host)
        networks = [
            ipaddress.ip_network(value)
            for value in config.key_value_store_allowed_networks
        ]
        if (
            address.is_unspecified
            or address.is_multicast
            or not any(
                network.version == address.version and address in network
                for network in networks
            )
        ):
            raise KeyValueStoreError(
                "forbidden",
                "The configured provider address is not allowed by server policy.",
                403,
            )
        if not settings.tls and not (
            settings.allow_insecure_loopback and address.is_loopback
        ):
            raise KeyValueStoreError(
                "forbidden",
                "Unencrypted provider connections are allowed only for loopback.",
                403,
            )
        return

    parsed = urlsplit(settings.base_url)
    address = ipaddress.ip_address(parsed.hostname)
    networks = [
        ipaddress.ip_network(value) for value in config.key_value_store_allowed_networks
    ]
    if address.is_unspecified or address.is_multicast:
        raise KeyValueStoreError(
            "forbidden", "The configured provider address is not allowed.", 403
        )
    if not any(
        network.version == address.version and address in network
        for network in networks
    ):
        raise KeyValueStoreError(
            "forbidden",
            "The configured provider address is not allowed by server policy.",
            403,
        )
    if parsed.scheme == "http" and not (
        settings.allow_http_loopback and address.is_loopback
    ):
        raise KeyValueStoreError(
            "forbidden",
            "Unencrypted provider connections are allowed only for loopback.",
            403,
        )


def operation_permissions(
    instance, user_id: UUID
) -> tuple[List[KeyValueOperation], bool, bool]:
    owner = instance.owner_id == user_id
    grants = instance.permissions or {}
    grant = grants.get(str(user_id), {})
    if owner:
        grant = grants.get(str(instance.owner_id), grant)
    if not grant:
        return [], owner, owner
    try:
        operations = [
            KeyValueOperation(operation) for operation in grant.get("operations", [])
        ]
    except (AttributeError, ValueError):
        operations = []
    return operations, owner, owner


def workspace_templates(
    workspace_id: UUID, user_id: UUID
) -> List[KeyValueStoreTemplateConfig]:
    return [
        template
        for template in config.key_value_store_templates
        if template.workspace_id == workspace_id
        and user_id in template.allowed_user_ids
    ]


def template_permissions(
    template: KeyValueStoreTemplateConfig, user_id: UUID
) -> List[KeyValueOperation]:
    return template.permissions.get(user_id, [])


def resolve_scoped_key(
    paths, path_id: Optional[UUID], key: Optional[str]
) -> Optional[str]:
    try:
        parsed_paths = [KeyValuePath.model_validate(path) for path in paths]
    except (TypeError, ValueError) as error:
        raise KeyValueStoreError(
            "configuration_required", "The configured store paths are invalid.", 409
        ) from error

    if key is not None:
        try:
            validate_relative_store_path(key)
        except ValueError as error:
            raise KeyValueStoreError(
                "invalid_request", "The key must be a safe relative path.", 400
            ) from error

    if not parsed_paths:
        if path_id is not None:
            raise KeyValueStoreError(
                "invalid_request", "This store has no configured paths.", 400
            )
        return key
    if path_id is None:
        raise KeyValueStoreError(
            "invalid_request", "Select a store path before using keys.", 400
        )
    path = next((item for item in parsed_paths if item.id == path_id), None)
    if path is None:
        raise KeyValueStoreError(
            "not_found", "The selected store path was not found.", 404
        )
    if key is None:
        return None
    resolved_key = f"{path.base_path}/{key}" if path.base_path else key
    try:
        validate_relative_store_path(resolved_key)
    except ValueError as error:
        raise KeyValueStoreError(
            "invalid_request", "The key escapes the selected store path.", 400
        ) from error
    return resolved_key


def resolve_scoped_prefix(paths, path_id: Optional[UUID], prefix: Optional[str]):
    try:
        parsed_paths = [KeyValuePath.model_validate(path) for path in paths]
    except (TypeError, ValueError) as error:
        raise KeyValueStoreError(
            "configuration_required", "The configured store paths are invalid.", 409
        ) from error

    relative_prefix = prefix or ""
    try:
        validate_relative_store_path(relative_prefix, allow_empty=True)
    except ValueError as error:
        raise KeyValueStoreError(
            "invalid_request", "The list prefix must be a safe relative path.", 400
        ) from error

    if not parsed_paths:
        if path_id is not None:
            raise KeyValueStoreError(
                "invalid_request", "This store has no configured paths.", 400
            )
        base_path = ""
    else:
        if path_id is None:
            raise KeyValueStoreError(
                "invalid_request", "Select a store path before listing keys.", 400
            )
        path = next((item for item in parsed_paths if item.id == path_id), None)
        if path is None:
            raise KeyValueStoreError(
                "not_found", "The selected store path was not found.", 404
            )
        base_path = path.base_path

    scope_prefix = f"{base_path}/" if base_path else ""
    scoped_prefix = f"{scope_prefix}{relative_prefix}"
    if not scoped_prefix:
        raise KeyValueStoreError(
            "invalid_request", "A relative list prefix is required.", 400
        )
    try:
        validate_relative_store_path(scoped_prefix)
    except ValueError as error:
        raise KeyValueStoreError(
            "invalid_request", "The list prefix must be a safe relative path.", 400
        ) from error
    return scoped_prefix, scope_prefix


class KeyValueStoreRegistry:
    """Fixed provider registry; client input never selects an import path or class."""

    MAX_TRACKED_INSTANCE_LIMITS = 1000

    def __init__(self):
        self._providers = {"consul", "vault", "openbao", "redis"}
        self._adapter_provider_ids = frozenset({"consul", "vault", "openbao", "redis"})
        self._configurable_provider_ids = frozenset(
            {"consul", "vault", "openbao", "redis"}
        )
        self._client: Optional[httpx.AsyncClient] = None
        self._client_lock = asyncio.Lock()
        self._instance_limits: Dict[str, asyncio.Semaphore] = {}

    def is_supported(self, provider_id: str) -> bool:
        return (
            provider_id in self._providers and provider_id in self._adapter_provider_ids
        )

    def is_configurable(self, provider_id: str) -> bool:
        return provider_id in self._configurable_provider_ids

    def capabilities_for(
        self,
        provider_id: str,
        store_kind: KeyValueStoreKind,
        settings=None,
    ):
        if not self.is_supported(provider_id):
            return KeyValueStoreCapabilities(storeKind=store_kind)
        if provider_id == "consul":
            return KeyValueStoreCapabilities(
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
                storeKind=store_kind,
            )
        if provider_id in {"vault", "openbao"} and isinstance(
            settings, VaultInstanceSettings
        ):
            versioned = settings.kv_version == 2
            return KeyValueStoreCapabilities(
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
                storeKind=store_kind,
            )
        if (
            provider_id == "redis"
            and store_kind == KeyValueStoreKind.KV
            and isinstance(settings, RedisInstanceSettings)
        ):
            return KeyValueStoreCapabilities(
                get=True,
                set=True,
                delete=True,
                exists=True,
                list=True,
                health=True,
                ttl=False,
                versions=False,
                conditionalWrite=False,
                binaryValues=True,
                storeKind=KeyValueStoreKind.KV,
            )
        return KeyValueStoreCapabilities(storeKind=store_kind)

    async def create_adapter(
        self,
        provider_id: str,
        settings,
        token: Optional[str],
        connection_key: Optional[str] = None,
    ) -> KeyValueStoreAdapter:
        if not self.is_supported(provider_id):
            raise KeyValueStoreError(
                "unsupported_operation", "This store provider is not supported.", 501
            )
        expected_settings = {
            "consul": ConsulInstanceSettings,
            "vault": VaultInstanceSettings,
            "openbao": VaultInstanceSettings,
            "redis": RedisInstanceSettings,
        }[provider_id]
        if not isinstance(settings, expected_settings):
            raise KeyValueStoreError(
                "configuration_required", "The store configuration is incomplete.", 409
            )
        validate_provider_network(settings)
        if provider_id == "redis":
            async with self._client_lock:
                if (
                    connection_key is not None
                    and connection_key not in self._instance_limits
                    and len(self._instance_limits) >= self.MAX_TRACKED_INSTANCE_LIMITS
                ):
                    raise KeyValueStoreError(
                        "capacity_exceeded",
                        "The server has reached its configured store connection limit.",
                        503,
                    )
                limiter = (
                    self._instance_limits.setdefault(
                        connection_key,
                        asyncio.Semaphore(MAX_CONCURRENT_OPERATIONS_PER_INSTANCE),
                    )
                    if connection_key is not None
                    else None
                )
                if not hasattr(self, "_redis_limiter"):
                    self._redis_limiter = asyncio.Semaphore(MAX_PROVIDER_CONNECTIONS)
                redis_limiter = self._redis_limiter
                if not hasattr(self, "_redis_cursor_store"):
                    from services.redis_key_value_store import RedisScanCursorStore

                    self._redis_cursor_store = RedisScanCursorStore()
                cursor_store = self._redis_cursor_store
            from services.redis_key_value_store import RedisKeyValueStoreAdapter

            return RedisKeyValueStoreAdapter(
                settings,
                token,
                limiter=limiter,
                global_limiter=redis_limiter,
                cursor_store=cursor_store,
            )
        async with self._client_lock:
            if self._client is None or self._client.is_closed:
                limits = httpx.Limits(
                    max_connections=MAX_PROVIDER_CONNECTIONS,
                    max_keepalive_connections=MAX_PROVIDER_KEEPALIVE_CONNECTIONS,
                )
                self._client = httpx.AsyncClient(
                    transport=BoundedProviderTransport(
                        httpx.AsyncHTTPTransport(
                            verify=True,
                            trust_env=False,
                            limits=limits,
                            retries=0,
                        )
                    ),
                    limits=limits,
                    verify=True,
                    trust_env=False,
                    follow_redirects=False,
                )
            limiter = None
            if connection_key is not None:
                if (
                    connection_key not in self._instance_limits
                    and len(self._instance_limits) >= self.MAX_TRACKED_INSTANCE_LIMITS
                ):
                    raise KeyValueStoreError(
                        "capacity_exceeded",
                        "The server has reached its configured store connection limit.",
                        503,
                    )
                limiter = self._instance_limits.setdefault(
                    connection_key,
                    asyncio.Semaphore(MAX_CONCURRENT_OPERATIONS_PER_INSTANCE),
                )
        if provider_id == "consul":
            from services.consul_key_value_store import ConsulKeyValueStoreAdapter

            return ConsulKeyValueStoreAdapter(
                settings, token, client=self._client, limiter=limiter
            )
        if provider_id in {"vault", "openbao"}:
            from services.vault_key_value_store import VaultKeyValueStoreAdapter

            return VaultKeyValueStoreAdapter(
                settings,
                token,
                provider_id=provider_id,
                client=self._client,
                limiter=limiter,
            )
        raise KeyValueStoreError(
            "unsupported_operation", "This store provider is not supported.", 501
        )

    async def close(self) -> None:
        async with self._client_lock:
            if self._client is not None and not self._client.is_closed:
                await self._client.aclose()
            self._client = None
            self._instance_limits.clear()
            if hasattr(self, "_redis_cursor_store"):
                await self._redis_cursor_store.clear()
            if hasattr(self, "_redis_limiter"):
                del self._redis_limiter
            if hasattr(self, "_redis_cursor_store"):
                del self._redis_cursor_store


key_value_store_registry = KeyValueStoreRegistry()
