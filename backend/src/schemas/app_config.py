from typing import List, Optional

from pydantic import BaseModel, Field, HttpUrl, field_validator

from schemas.db import DBConfig
from schemas.debug import DebugConfig, defaultDebugConfig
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

    @field_validator("host", mode="before")
    @classmethod
    def strip_trailing_slash(cls, v: str) -> str:
        return v.rstrip("/") if isinstance(v, str) else v
