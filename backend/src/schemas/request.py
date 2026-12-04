import re
from enum import Enum
from typing import Optional, List, Any, Literal
from uuid import UUID
from pydantic import ConfigDict, BaseModel, Field, field_validator, model_validator

from schemas.base_schema import BaseSchema
from schemas.methode import HttpMethod


class RequestType(str, Enum):
    HTTP = "http"
    WEBSOCKET = "websocket"
    KAFKA = "kafka"
    MQTT = "mqtt"


class KafkaRequestConfig(BaseModel):
    broker: str = ""
    topic: str = ""
    action: Literal["publish", "consume"] = "publish"
    consumer_group: str = ""
    offset: Literal["earliest", "latest"] = "latest"
    payload: Any = ""
    security_protocol: Literal["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"] = (
        "PLAINTEXT"
    )
    sasl_mechanism: Optional[Literal["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"]] = None
    sasl_plain_username: Optional[str] = None
    sasl_plain_password: Optional[str] = None

    @field_validator("broker", "topic", "consumer_group", "sasl_plain_username")
    @classmethod
    def strip_text_fields(cls, value: Optional[str]) -> Optional[str]:
        return value.strip() if value is not None else None

    @model_validator(mode="after")
    def validate_sasl_settings(self):
        uses_sasl = self.security_protocol.startswith("SASL_")
        credentials = (
            self.sasl_mechanism,
            self.sasl_plain_username,
            self.sasl_plain_password,
        )
        if uses_sasl and not all(credentials):
            raise ValueError(
                "SASL protocols require a supported mechanism, username and password"
            )
        if not uses_sasl and any(credentials):
            raise ValueError("SASL credentials require a SASL security protocol")
        return self


class MqttRequestConfig(BaseModel):
    host: str = ""
    port: int = Field(default=1883, ge=1, le=65535)
    topic: str = ""
    action: Literal["publish", "subscribe"] = "publish"
    payload: str = ""
    qos: Literal[0, 1, 2] = 0
    tls: bool = False
    username: Optional[str] = None
    password: Optional[str] = None

    @field_validator("host", "topic")
    @classmethod
    def strip_text_fields(cls, value: str) -> str:
        return value.strip()

    @field_validator("username", "password")
    @classmethod
    def validate_environment_reference(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and not re.fullmatch(
            r"\$\{env\.[A-Za-z_][A-Za-z0-9_]*}", value
        ):
            raise ValueError(
                "MQTT credentials must reference a personal collection environment"
            )
        return value

    @model_validator(mode="after")
    def validate_credentials(self):
        if bool(self.username) != bool(self.password):
            raise ValueError("MQTT username and password must both be configured")
        return self


class RequestCreateDTO(BaseModel):
    name: str
    folder_id: UUID
    url: Optional[str] = ""
    body: Optional[Any] = None
    query_params: Optional[List[dict]] = None
    headers: Optional[List[dict]] = None
    method: Optional[HttpMethod] = HttpMethod.GET
    request_type: RequestType = RequestType.HTTP
    kafka_config: Optional[KafkaRequestConfig] = None
    mqtt_config: Optional[MqttRequestConfig] = None


class RequestUpdateDTO(BaseModel):
    name: Optional[str] = None
    url: Optional[str] = None
    body: Optional[Any] = None
    query_params: Optional[List[dict]] = None
    headers: Optional[List[dict]] = None
    method: Optional[HttpMethod] = None
    request_type: Optional[RequestType] = None
    kafka_config: Optional[KafkaRequestConfig] = None
    mqtt_config: Optional[MqttRequestConfig] = None
    folder_id: Optional[UUID] = None


class RequestDTO(BaseSchema):
    model_config = ConfigDict(extra="ignore")
    name: str
    sort_order: Optional[int] = None
    url: Optional[str] = None
    body: Optional[Any] = None
    query_params: Optional[List[dict]] = None
    headers: Optional[List[dict]] = None
    method: HttpMethod
    request_type: RequestType = RequestType.HTTP
    kafka_config: Optional[KafkaRequestConfig] = None
    mqtt_config: Optional[MqttRequestConfig] = None
    folder_id: Optional[UUID] = None
