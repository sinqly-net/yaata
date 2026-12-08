import asyncio
import base64
import hashlib
import ipaddress
from dataclasses import dataclass
from typing import Dict, List, Optional, Protocol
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
    VaultInstanceSettings,
    validate_relative_store_path,
)


class KeyValueStoreError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


class KeyValueStoreAdapter(Protocol):
    capabilities: KeyValueStoreCapabilities

    async def health(self): ...

    async def get(self, key: str, options): ...

    async def set(self, key: str, value: str, options): ...

    async def delete(self, key: str, options): ...

    async def exists(self, key: str, options): ...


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


def validate_provider_network(settings: ConsulInstanceSettings) -> None:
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


class KeyValueStoreRegistry:
    """Fixed provider registry; client input never selects an import path or class."""

    MAX_TRACKED_INSTANCE_LIMITS = 1000

    def __init__(self):
        self._providers = {"consul", "vault", "openbao"}
        self._adapter_provider_ids = frozenset({"consul", "vault", "openbao"})
        self._client: Optional[httpx.AsyncClient] = None
        self._client_lock = asyncio.Lock()
        self._instance_limits: Dict[str, asyncio.Semaphore] = {}

    def is_supported(self, provider_id: str) -> bool:
        return (
            provider_id in self._providers and provider_id in self._adapter_provider_ids
        )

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
        validate_provider_network(settings)
        async with self._client_lock:
            if self._client is None or self._client.is_closed:
                self._client = httpx.AsyncClient(
                    limits=httpx.Limits(
                        max_connections=100, max_keepalive_connections=20
                    ),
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
                    connection_key, asyncio.Semaphore(10)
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


key_value_store_registry = KeyValueStoreRegistry()
