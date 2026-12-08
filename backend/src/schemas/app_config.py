import ipaddress
from typing import List, Optional
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, HttpUrl, field_validator, model_validator

from schemas.db import DBConfig
from schemas.debug import DebugConfig, defaultDebugConfig
from schemas.key_value_store import KeyValueStoreTemplateConfig
from schemas.oidc import OIDCConfig
from schemas.session_config import SessionConfig


class AppConfig(BaseModel):
    version: float
    host: HttpUrl
    oidc: OIDCConfig
    session: SessionConfig = SessionConfig()
    db: DBConfig
    debug: Optional[DebugConfig] = defaultDebugConfig
    websocket_allowed_origins: List[str] = Field(default_factory=list)
    websocket_allowed_hosts: List[str] = Field(default_factory=list)
    key_value_store_allowed_networks: List[str] = Field(default_factory=list)
    key_value_store_templates: List[KeyValueStoreTemplateConfig] = Field(
        default_factory=list
    )
    key_value_store_encryption_key: Optional[str] = Field(default=None, min_length=32)

    @field_validator("key_value_store_allowed_networks")
    @classmethod
    def validate_key_value_store_networks(cls, values: List[str]) -> List[str]:
        try:
            return [str(ipaddress.ip_network(value, strict=False)) for value in values]
        except ValueError as error:
            raise ValueError(
                "Key-value store networks must be valid IP networks"
            ) from error

    @model_validator(mode="after")
    def validate_key_value_store_templates(self):
        template_ids = [template.id for template in self.key_value_store_templates]
        if len(template_ids) != len(set(template_ids)):
            raise ValueError("Key-value store template IDs must be unique")

        networks = [
            ipaddress.ip_network(value)
            for value in self.key_value_store_allowed_networks
        ]
        for template in self.key_value_store_templates:
            if template.provider_id not in {"consul", "vault", "openbao", "redis"}:
                continue
            if template.provider_id == "redis":
                settings = template.redis
                address = ipaddress.ip_address(settings.host)
            else:
                settings = (
                    template.consul
                    if template.provider_id == "consul"
                    else template.vault
                )
                address = ipaddress.ip_address(urlsplit(settings.base_url).hostname)
            if not any(
                address.version == network.version and address in network
                for network in networks
            ):
                raise ValueError(
                    "Key-value store template endpoint must be inside an allowed network"
                )
        return self

    @field_validator("key_value_store_encryption_key")
    @classmethod
    def reject_blank_key_value_encryption_key(
        cls, value: Optional[str]
    ) -> Optional[str]:
        if value is not None and not value.strip():
            raise ValueError("Key-value store encryption key cannot be blank")
        return value

    @field_validator("host", mode="before")
    @classmethod
    def strip_trailing_slash(cls, v: str) -> str:
        return v.rstrip("/") if isinstance(v, str) else v
