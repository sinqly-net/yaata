from enum import Enum
from typing import Optional, List, Any, Literal
from uuid import UUID
from pydantic import ConfigDict, BaseModel, field_validator, model_validator

from schemas.base_schema import BaseSchema
from schemas.methode import HttpMethod


class RequestType(str, Enum):
    HTTP = "http"
    WEBSOCKET = "websocket"
    KAFKA = "kafka"


class KafkaRequestConfig(BaseModel):
    broker: str = ""
    topic: str = ""
    action: Literal["publish", "consume"] = "publish"
    consumer_group: str = ""
    offset: Literal["earliest", "latest"] = "latest"
    payload: Any = ""
    security_protocol: Literal["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"] = "PLAINTEXT"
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
        credentials = (self.sasl_mechanism, self.sasl_plain_username, self.sasl_plain_password)
        if uses_sasl and not all(credentials):
            raise ValueError("SASL protocols require a supported mechanism, username and password")
        if not uses_sasl and any(credentials):
            raise ValueError("SASL credentials require a SASL security protocol")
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


class RequestUpdateDTO(BaseModel):
    name: Optional[str] = None
    url: Optional[str] = None
    body: Optional[Any] = None
    query_params: Optional[List[dict]] = None
    headers: Optional[List[dict]] = None
    method: Optional[HttpMethod] = None
    request_type: Optional[RequestType] = None
    kafka_config: Optional[KafkaRequestConfig] = None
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
    folder_id: Optional[UUID] = None
