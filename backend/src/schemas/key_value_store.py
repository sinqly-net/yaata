import ipaddress
import re
from enum import Enum
from typing import Dict, List, Optional
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class KeyValueStoreKind(str, Enum):
    KV = "kv"
    SECRET = "secret"


class KeyValueOperation(str, Enum):
    GET = "get"
    SET = "set"
    DELETE = "delete"
    EXISTS = "exists"
    LIST = "list"
    HEALTH = "health"


class KeyValueEncoding(str, Enum):
    UTF8 = "utf8"
    BASE64 = "base64"


_ENCODED_PATH_DELIMITER_PATTERN = re.compile(r"%(?:00|25|2e|2f|5c)", re.IGNORECASE)
_PATH_SCHEME_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


def validate_relative_store_path(value: str, *, allow_empty: bool = False) -> str:
    if not value and not allow_empty:
        raise ValueError("Path cannot be empty")
    if (
        value.startswith("/")
        or "\\" in value
        or "\x00" in value
        or any(ord(character) < 0x20 or ord(character) == 0x7F for character in value)
        or _PATH_SCHEME_PATTERN.match(value.lstrip())
        or _ENCODED_PATH_DELIMITER_PATTERN.search(value)
        or any(segment in {".", ".."} for segment in value.split("/"))
    ):
        raise ValueError("Path must be relative and cannot contain traversal syntax")
    try:
        encoded_length = len(value.encode("utf-8"))
    except UnicodeEncodeError as error:
        raise ValueError("Path must be valid UTF-8") from error
    if encoded_length > 512:
        raise ValueError("Path exceeds the 512-byte limit")
    return value


class KeyValuePath(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: UUID
    name: str = Field(min_length=1, max_length=80)
    base_path: str = Field(default="", alias="basePath", max_length=512)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Path name cannot be empty")
        return value

    @field_validator("base_path")
    @classmethod
    def validate_base_path(cls, value: str) -> str:
        if value.startswith("/") or "\\" in value:
            raise ValueError("Path must be relative and use forward slashes")
        value = value.rstrip("/")
        return validate_relative_store_path(value, allow_empty=True)


class ConsulInstanceSettings(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    base_url: str = Field(alias="baseUrl", max_length=256)
    datacenter: Optional[str] = Field(default=None, max_length=128)
    namespace: Optional[str] = Field(default=None, max_length=128)
    allow_http_loopback: bool = Field(default=False, alias="allowHttpLoopback")
    timeout_seconds: float = Field(default=3.0, alias="timeoutSeconds", gt=0, le=10)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.path not in {"", "/"}
        ):
            raise ValueError(
                "Consul URL must be an HTTP(S) origin without credentials or a path"
            )
        try:
            ipaddress.ip_address(parsed.hostname)
            parsed.port
        except ValueError as error:
            raise ValueError(
                "Consul URL must use an IP literal and a valid port"
            ) from error
        return value.rstrip("/")

    @model_validator(mode="after")
    def validate_transport(self):
        parsed = urlsplit(self.base_url)
        address = ipaddress.ip_address(parsed.hostname)
        if parsed.scheme == "http" and not (
            self.allow_http_loopback and address.is_loopback
        ):
            raise ValueError(
                "Consul requires HTTPS except for explicitly enabled loopback"
            )
        return self


class VaultInstanceSettings(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    base_url: str = Field(alias="baseUrl", max_length=256)
    mount: str = Field(default="secret", min_length=1, max_length=128)
    kv_version: int = Field(default=2, alias="kvVersion", ge=1, le=2)
    namespace: Optional[str] = Field(default=None, max_length=128)
    allow_http_loopback: bool = Field(default=False, alias="allowHttpLoopback")
    timeout_seconds: float = Field(default=3.0, alias="timeoutSeconds", gt=0, le=10)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.path not in {"", "/"}
        ):
            raise ValueError(
                "Vault URL must be an HTTP(S) origin without credentials or a path"
            )
        try:
            ipaddress.ip_address(parsed.hostname)
            parsed.port
        except ValueError as error:
            raise ValueError(
                "Vault URL must use an IP literal and a valid port"
            ) from error
        return value.rstrip("/")

    @field_validator("mount")
    @classmethod
    def validate_mount(cls, value: str) -> str:
        value = value.strip("/")
        if (
            not value
            or "\\" in value
            or any(segment in {".", ".."} for segment in value.split("/"))
        ):
            raise ValueError("Vault mount must be a safe relative path")
        return value

    @model_validator(mode="after")
    def validate_transport(self):
        parsed = urlsplit(self.base_url)
        address = ipaddress.ip_address(parsed.hostname)
        if parsed.scheme == "http" and not (
            self.allow_http_loopback and address.is_loopback
        ):
            raise ValueError(
                "Vault requires HTTPS except for explicitly enabled loopback"
            )
        return self


class RedisInstanceSettings(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    host: str = Field(min_length=1, max_length=128)
    port: int = Field(default=6379, ge=1, le=65535)
    database: int = Field(default=0, ge=0, le=15)
    username: Optional[str] = Field(default=None, max_length=128)
    tls: bool = True
    allow_insecure_loopback: bool = Field(default=False, alias="allowInsecureLoopback")
    timeout_seconds: float = Field(default=3.0, alias="timeoutSeconds", gt=0, le=10)

    @field_validator("host")
    @classmethod
    def validate_host(cls, value: str) -> str:
        normalized = value.strip()
        if normalized.startswith("[") and normalized.endswith("]"):
            normalized = normalized[1:-1]
        if "%" in normalized:
            raise ValueError("Redis host cannot include an IPv6 scope identifier")
        try:
            address = ipaddress.ip_address(normalized)
        except ValueError as error:
            raise ValueError("Redis host must be an IP literal") from error
        if address.is_unspecified or address.is_multicast:
            raise ValueError("Redis host must be a usable unicast address")
        return str(address)

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        value = value.strip()
        if not value:
            return None
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", value):
            raise ValueError("Redis username contains unsupported characters")
        return value

    @model_validator(mode="after")
    def validate_transport(self):
        address = ipaddress.ip_address(self.host)
        if not self.tls and not (self.allow_insecure_loopback and address.is_loopback):
            raise ValueError(
                "Redis requires TLS except for explicitly enabled loopback"
            )
        return self


class KeyValueStoreTemplateConfig(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: str = Field(
        min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$"
    )
    provider_id: str = Field(alias="providerId", pattern=r"^[a-z][a-z0-9_-]*$")
    display_name: str = Field(alias="displayName", min_length=1, max_length=128)
    store_kind: KeyValueStoreKind = Field(alias="storeKind")
    workspace_id: UUID = Field(alias="workspaceId")
    allowed_user_ids: List[UUID] = Field(default_factory=list, alias="allowedUserIds")
    permissions: Dict[UUID, List[KeyValueOperation]] = Field(default_factory=dict)
    consul: Optional[ConsulInstanceSettings] = None
    vault: Optional[VaultInstanceSettings] = None
    redis: Optional[RedisInstanceSettings] = None
    token_env: Optional[str] = Field(default=None, alias="tokenEnv", max_length=128)
    password_env: Optional[str] = Field(
        default=None, alias="passwordEnv", max_length=128
    )

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Template display name cannot be empty")
        return value

    @field_validator("token_env")
    @classmethod
    def validate_token_env(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and not re.fullmatch(r"[A-Z_][A-Z0-9_]*", value):
            raise ValueError("tokenEnv must be an environment variable name")
        return value

    @field_validator("password_env")
    @classmethod
    def validate_password_env(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and not re.fullmatch(r"[A-Z_][A-Z0-9_]*", value):
            raise ValueError("passwordEnv must be an environment variable name")
        return value

    @model_validator(mode="after")
    def validate_template(self):
        if len(self.allowed_user_ids) != len(set(self.allowed_user_ids)):
            raise ValueError("Template user IDs must be unique")
        if set(self.permissions) - set(self.allowed_user_ids):
            raise ValueError(
                "Template permissions can only be assigned to allowed users"
            )
        for operations in self.permissions.values():
            if len(operations) != len(set(operations)):
                raise ValueError("Template operations must be unique per user")
        if self.provider_id == "consul":
            if self.consul is None or self.vault is not None or self.redis is not None:
                raise ValueError("Consul templates require Consul connection settings")
        elif self.provider_id in {"vault", "openbao"}:
            if self.vault is None or self.consul is not None or self.redis is not None:
                raise ValueError("Vault-compatible templates require Vault settings")
        elif self.provider_id == "redis":
            if self.redis is None or self.consul is not None or self.vault is not None:
                raise ValueError("Redis templates require Redis connection settings")
        elif any((self.consul, self.vault, self.redis)):
            raise ValueError("Provider settings do not match the template provider")
        if self.provider_id == "redis":
            if self.store_kind != KeyValueStoreKind.KV:
                raise ValueError("Redis stores must use the key-value store kind")
            if any(self.permissions.values()):
                raise ValueError("Unsupported Redis templates cannot grant operations")
            if self.token_env is not None:
                raise ValueError("Redis templates must use passwordEnv, not tokenEnv")
        elif self.password_env is not None:
            raise ValueError("passwordEnv is only valid for Redis templates")
        if (
            self.provider_id in {"vault", "openbao"}
            and self.store_kind != KeyValueStoreKind.SECRET
        ):
            raise ValueError("Vault-compatible stores must use the secret store kind")
        if (
            self.provider_id in {"consul", "vault", "openbao"}
            and self.store_kind == KeyValueStoreKind.SECRET
            and not self.token_env
        ):
            raise ValueError("Secret templates require a token environment reference")
        return self


class KeyValueStoreTemplateDTO(BaseModel):
    id: str
    provider_id: str = Field(alias="providerId")
    display_name: str = Field(alias="displayName")
    store_kind: KeyValueStoreKind = Field(alias="storeKind")
    workspace_id: UUID = Field(alias="workspaceId")
    operations: List[KeyValueOperation]
    supported: bool


class KeyValueStoreCapabilities(BaseModel):
    get: bool = False
    set: bool = False
    delete: bool = False
    exists: bool = False
    list: bool = False
    health: bool = False
    ttl: bool = False
    versions: bool = False
    conditional_write: bool = Field(default=False, alias="conditionalWrite")
    binary_values: bool = Field(default=False, alias="binaryValues")
    store_kind: KeyValueStoreKind = Field(alias="storeKind")


class KeyValueStoreInstanceDTO(BaseModel):
    id: UUID
    provider_id: str = Field(alias="providerId")
    display_name: str = Field(alias="displayName")
    store_kind: KeyValueStoreKind = Field(alias="storeKind")
    workspace_id: UUID = Field(alias="workspaceId")
    template_id: Optional[str] = Field(default=None, alias="templateId")
    consul: Optional[ConsulInstanceSettings] = None
    vault: Optional[VaultInstanceSettings] = None
    redis: Optional[RedisInstanceSettings] = None
    paths: List[KeyValuePath]
    selected_path_id: Optional[UUID] = Field(default=None, alias="selectedPathId")
    operations: List[KeyValueOperation]
    grants: Dict[str, List[KeyValueOperation]] = Field(default_factory=dict)
    capabilities: KeyValueStoreCapabilities
    has_credential: bool = Field(alias="hasCredential")
    is_owner: bool = Field(alias="isOwner")
    can_manage: bool = Field(alias="canManage")
    supported: bool
    available: bool


class KeyValueStoreAccessGrant(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    user_id: UUID = Field(alias="userId")
    operations: List[KeyValueOperation] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_permissions(self):
        if len(self.operations) != len(set(self.operations)):
            raise ValueError("Access grant operations must be unique")
        return self


class KeyValueStoreInstanceCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    workspace_id: UUID = Field(alias="workspaceId")
    provider_id: str = Field(
        default="consul", alias="providerId", pattern=r"^[a-z][a-z0-9_-]*$"
    )
    display_name: str = Field(alias="displayName", min_length=1, max_length=128)
    store_kind: KeyValueStoreKind = Field(
        default=KeyValueStoreKind.KV, alias="storeKind"
    )
    consul: Optional[ConsulInstanceSettings] = None
    vault: Optional[VaultInstanceSettings] = None
    redis: Optional[RedisInstanceSettings] = None
    template_id: Optional[str] = Field(default=None, alias="templateId", max_length=128)
    credential: Optional[str] = Field(default=None, max_length=4096, repr=False)
    operations: Optional[List[KeyValueOperation]] = None
    paths: List[KeyValuePath] = Field(default_factory=list)
    grants: List[KeyValueStoreAccessGrant] = Field(default_factory=list)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Store display name cannot be empty")
        return value

    @model_validator(mode="after")
    def validate_instance(self):
        if self.provider_id not in {"consul", "vault", "openbao", "redis"}:
            raise ValueError("This provider is not implemented")
        settings_by_provider = {
            "consul": self.consul,
            "vault": self.vault,
            "openbao": self.vault,
            "redis": self.redis,
        }
        expected_settings = settings_by_provider[self.provider_id]
        if bool(self.template_id) == (expected_settings is not None):
            raise ValueError("Provide either a shared template or provider settings")
        if not self.template_id and expected_settings is None:
            raise ValueError("Connection settings do not match the provider")
        provider_settings = {
            "consul": self.consul,
            "vault": self.vault,
            "openbao": self.vault,
            "redis": self.redis,
        }
        if any(
            value is not None
            for provider_id, value in provider_settings.items()
            if provider_id != self.provider_id
            and not (
                self.provider_id in {"vault", "openbao"}
                and provider_id in {"vault", "openbao"}
            )
        ):
            raise ValueError("Connection settings do not match the provider")
        if (
            self.provider_id in {"vault", "openbao"}
            and self.store_kind != KeyValueStoreKind.SECRET
        ):
            raise ValueError("Vault-compatible stores must use the secret store kind")
        if self.provider_id == "redis" and self.store_kind != KeyValueStoreKind.KV:
            raise ValueError("Redis stores must use the key-value store kind")
        if self.provider_id == "redis" and (
            any(self.operations or []) or any(grant.operations for grant in self.grants)
        ):
            raise ValueError("Unsupported Redis stores cannot grant operations")
        if self.store_kind == KeyValueStoreKind.SECRET and not (
            self.template_id or self.credential
        ):
            raise ValueError("Secret store authentication is required")
        path_ids = [path.id for path in self.paths]
        if len(path_ids) != len(set(path_ids)):
            raise ValueError("Path IDs must be unique")
        names = [path.name.casefold() for path in self.paths]
        if len(names) != len(set(names)):
            raise ValueError("Path names must be unique")
        if self.operations is not None and len(self.operations) != len(
            set(self.operations)
        ):
            raise ValueError("Instance operation permissions must be unique")
        grant_user_ids = [grant.user_id for grant in self.grants]
        if len(grant_user_ids) != len(set(grant_user_ids)):
            raise ValueError("Access grant users must be unique")
        return self


class KeyValueStoreInstanceUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    display_name: str = Field(alias="displayName", min_length=1, max_length=128)
    consul: Optional[ConsulInstanceSettings] = None
    vault: Optional[VaultInstanceSettings] = None
    redis: Optional[RedisInstanceSettings] = None
    credential: Optional[str] = Field(default=None, max_length=4096, repr=False)
    replace_credential: bool = Field(default=False, alias="replaceCredential")
    clear_credential: bool = Field(default=False, alias="clearCredential")
    operations: List[KeyValueOperation]
    paths: List[KeyValuePath]
    grants: List[KeyValueStoreAccessGrant] = Field(default_factory=list)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Store display name cannot be empty")
        return value

    @model_validator(mode="after")
    def validate_update(self):
        ids = [path.id for path in self.paths]
        names = [path.name.casefold() for path in self.paths]
        if len(ids) != len(set(ids)) or len(names) != len(set(names)):
            raise ValueError("Path IDs and names must be unique")
        grant_user_ids = [grant.user_id for grant in self.grants]
        if len(grant_user_ids) != len(set(grant_user_ids)):
            raise ValueError("Access grant users must be unique")
        if self.clear_credential and self.replace_credential:
            raise ValueError(
                "Credential cannot be replaced and cleared at the same time"
            )
        if self.replace_credential and not (
            self.credential and self.credential.strip()
        ):
            raise ValueError("Replacement credential cannot be empty")
        if (
            not self.replace_credential
            and self.credential is not None
            and self.credential.strip()
        ):
            raise ValueError("Set replaceCredential to update the credential")
        if (
            sum(value is not None for value in (self.consul, self.vault, self.redis))
            > 1
        ):
            raise ValueError("Only one provider configuration can be updated")
        return self


class KeyValuePathSelectionUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    selected_path_id: Optional[UUID] = Field(default=None, alias="selectedPathId")


class KeyValueOperationOptions(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    version: Optional[str] = Field(default=None, max_length=128)
    if_version: Optional[str] = Field(
        default=None, alias="ifVersion", max_length=20, pattern=r"^[0-9]+$"
    )
    ttl_seconds: Optional[int] = Field(
        default=None, alias="ttlSeconds", gt=0, le=31536000
    )
    content_type: Optional[str] = Field(
        default=None, alias="contentType", max_length=128
    )
    encoding: KeyValueEncoding = KeyValueEncoding.UTF8
    prefix: Optional[str] = Field(default=None, max_length=512)
    cursor: Optional[str] = Field(default=None, max_length=512)
    limit: Optional[int] = Field(default=None, gt=0, le=1000)

    @field_validator("prefix")
    @classmethod
    def validate_prefix(cls, value: Optional[str]) -> Optional[str]:
        if value is not None:
            try:
                validate_relative_store_path(value, allow_empty=True)
            except ValueError as error:
                raise ValueError(
                    "Prefix must be a relative path inside the selected store path"
                ) from error
        return value


class KeyValueOperationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    instance_id: UUID = Field(alias="instanceId")
    path_id: Optional[UUID] = Field(default=None, alias="pathId")
    operation: KeyValueOperation
    key: Optional[str] = Field(default=None, max_length=512)
    value: Optional[str] = Field(default=None, max_length=700000)
    options: KeyValueOperationOptions = Field(default_factory=KeyValueOperationOptions)

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        try:
            return validate_relative_store_path(value)
        except ValueError as error:
            raise ValueError("Key must be a safe relative UTF-8 path") from error

    @model_validator(mode="after")
    def validate_operation(self):
        key_operations = {
            KeyValueOperation.GET,
            KeyValueOperation.SET,
            KeyValueOperation.DELETE,
            KeyValueOperation.EXISTS,
        }
        if self.operation in key_operations and self.key is None:
            raise ValueError("A key is required for this operation")
        if self.operation == KeyValueOperation.SET and self.value is None:
            raise ValueError("A value is required for set operations")
        if self.operation != KeyValueOperation.SET and self.value is not None:
            raise ValueError("Values are accepted only for set operations")
        if (
            self.operation in {KeyValueOperation.HEALTH, KeyValueOperation.LIST}
            and self.key is not None
        ):
            raise ValueError("Health and list operations do not accept a key")
        if self.operation == KeyValueOperation.HEALTH and self.path_id is not None:
            raise ValueError("Health checks do not accept a store path")
        return self


class KeyValueOperationResult(BaseModel):
    found: Optional[bool] = None
    exists: Optional[bool] = None
    deleted: Optional[bool] = None
    value: Optional[str] = None
    encoding: Optional[KeyValueEncoding] = None
    content_type: Optional[str] = Field(default=None, alias="contentType")
    version: Optional[str] = None
    healthy: Optional[bool] = None
    keys: List[str] = Field(default_factory=list)
    next_cursor: Optional[str] = Field(default=None, alias="nextCursor")


class KeyValueOperationResponse(BaseModel):
    instance_id: UUID = Field(alias="instanceId")
    operation: KeyValueOperation
    store_kind: KeyValueStoreKind = Field(alias="storeKind")
    result: KeyValueOperationResult
