import ipaddress
import re
import ssl
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, Optional
from uuid import UUID

import aiomqtt
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection_environment import CollectionEnvironment
from models.request import Request as DBRequest
from schemas.mqtt import MqttExecutionDTO
from schemas.request import MqttRequestConfig
from services.variable_resolver import VariableResolver
from utils.workspace_permissions import (
    get_collection_id_for_folder,
    require_folder_access,
)

MAX_MQTT_MESSAGE_BYTES = 1024 * 1024
MQTT_HOST_LABEL = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
ENVIRONMENT_REFERENCE = re.compile(r"^\$\{env\.([A-Za-z_][A-Za-z0-9_]*)}$")


@dataclass
class PreparedMqttRequest:
    host: str
    port: int
    topic: str
    action: str
    payload: str
    tls: bool
    username: Optional[str]
    password: Optional[str]
    display_topic: Optional[str] = None
    qos: int = 0


class MqttExecutionService:
    client_factory = aiomqtt.Client

    @classmethod
    async def prepare_request(
        cls,
        dto: MqttExecutionDTO,
        db: AsyncSession,
        user_id: UUID,
    ) -> PreparedMqttRequest:
        db_request = await db.get(DBRequest, dto.id)
        if not db_request:
            raise HTTPException(status_code=404, detail="Request not found")
        if (db_request.request_type or "http") != "mqtt":
            raise HTTPException(
                status_code=400,
                detail="Only MQTT requests can use the MQTT execution endpoint",
            )
        await require_folder_access(db_request.folder_id, user_id, db, write=True)

        try:
            request_config = MqttRequestConfig.model_validate(
                db_request.mqtt_config or {}
            )
        except Exception as error:
            raise HTTPException(
                status_code=400, detail="MQTT request configuration is invalid"
            ) from error

        variable_cache: Dict[str, Any] = {}
        environment_variables: Dict[str, str] = {}
        if dto.environment_id:
            collection_id = await get_collection_id_for_folder(db_request.folder_id, db)
            environment_result = await db.execute(
                select(CollectionEnvironment).where(
                    CollectionEnvironment.id == dto.environment_id,
                    CollectionEnvironment.collection_id == collection_id,
                    CollectionEnvironment.user_id == user_id,
                )
            )
            environment = environment_result.scalar_one_or_none()
            if not environment:
                raise HTTPException(
                    status_code=400, detail="Environment not found for this collection"
                )
            environment_variables = (
                await VariableResolver.resolve_environment_variables(
                    environment.variables or {}, db, variable_cache, user_id
                )
            )

        host = await VariableResolver.resolve_text(
            request_config.host, db, variable_cache, user_id, environment_variables
        )
        topic = await VariableResolver.resolve_text(
            request_config.topic, db, variable_cache, user_id, environment_variables
        )
        payload = await VariableResolver.resolve_text(
            request_config.payload, db, variable_cache, user_id, environment_variables
        )
        if not isinstance(host, str) or not cls._is_valid_host(host):
            raise HTTPException(status_code=400, detail="Resolved MQTT host is invalid")
        if not isinstance(topic, str) or not cls._is_valid_topic(
            topic, request_config.action
        ):
            raise HTTPException(
                status_code=400, detail="Resolved MQTT topic or topic filter is invalid"
            )
        if not isinstance(payload, str):
            raise HTTPException(
                status_code=400, detail="Resolved MQTT payload is invalid"
            )

        username = None
        password = None
        if request_config.username and request_config.password:
            if not dto.environment_id:
                raise HTTPException(
                    status_code=400,
                    detail="Select a personal collection environment for MQTT credentials",
                )
            if not request_config.tls:
                raise HTTPException(
                    status_code=400,
                    detail="TLS is required when MQTT credentials are configured",
                )
            username_key = cls._environment_key(request_config.username)
            password_key = cls._environment_key(request_config.password)
            username = environment_variables.get(username_key or "")
            password = environment_variables.get(password_key or "")
            if not username or not password:
                raise HTTPException(
                    status_code=400,
                    detail="MQTT credentials are missing from the selected environment",
                )

        return PreparedMqttRequest(
            host=host,
            port=request_config.port,
            topic=topic,
            action=request_config.action,
            payload=payload,
            tls=request_config.tls,
            username=username,
            password=password,
            display_topic=request_config.topic,
            qos=request_config.qos,
        )

    @staticmethod
    def _environment_key(reference: str) -> Optional[str]:
        match = ENVIRONMENT_REFERENCE.fullmatch(reference)
        return match.group(1) if match else None

    @staticmethod
    def _is_valid_host(host: str) -> bool:
        if not host or len(host) > 253 or any(char.isspace() for char in host):
            return False
        try:
            ipaddress.ip_address(host)
            return True
        except ValueError:
            return all(
                MQTT_HOST_LABEL.fullmatch(label)
                for label in host.rstrip(".").split(".")
            )

    @staticmethod
    def _is_valid_topic(topic: str, action: str) -> bool:
        if not topic or len(topic.encode("utf-8")) > 65535 or "\x00" in topic:
            return False
        levels = topic.split("/")
        for index, level in enumerate(levels):
            if "#" in level and not (
                action == "subscribe" and level == "#" and index == len(levels) - 1
            ):
                return False
            if "+" in level and not (action == "subscribe" and level == "+"):
                return False
        return True

    @staticmethod
    def _client_options(request: PreparedMqttRequest) -> Dict[str, Any]:
        return {
            "hostname": request.host,
            "port": request.port,
            "protocol": aiomqtt.ProtocolVersion.V311,
            "timeout": 10,
            "keepalive": 30,
            "clean_session": True,
            "username": request.username,
            "password": request.password,
            "tls_context": ssl.create_default_context() if request.tls else None,
            "max_queued_incoming_messages": 100,
        }

    @classmethod
    async def publish(cls, request: PreparedMqttRequest) -> Dict[str, Any]:
        if request.action != "publish":
            raise HTTPException(
                status_code=400,
                detail="This MQTT request is configured for subscribing",
            )
        payload = request.payload.encode("utf-8")
        if len(payload) > MAX_MQTT_MESSAGE_BYTES:
            raise HTTPException(
                status_code=413, detail="MQTT messages are limited to 1 MiB"
            )
        try:
            async with cls.client_factory(**cls._client_options(request)) as client:
                await client.publish(request.topic, payload=payload, qos=request.qos)
        except HTTPException:
            raise
        except Exception as error:
            raise HTTPException(
                status_code=502, detail="MQTT broker connection or publish failed"
            ) from error
        return {"topic": request.display_topic or request.topic, "qos": request.qos}

    @classmethod
    async def subscribe(
        cls, request: PreparedMqttRequest
    ) -> AsyncIterator[Dict[str, Any]]:
        if request.action != "subscribe":
            raise HTTPException(
                status_code=400, detail="This MQTT request is configured for publishing"
            )
        try:
            async with cls.client_factory(**cls._client_options(request)) as client:
                await client.subscribe(request.topic, qos=request.qos)
                yield {"type": "start", "topic": request.display_topic or request.topic}
                async for message in client.messages:
                    payload = bytes(message.payload)
                    truncated = len(payload) > MAX_MQTT_MESSAGE_BYTES
                    payload_text = payload[:MAX_MQTT_MESSAGE_BYTES].decode(
                        "utf-8", errors="replace"
                    )
                    yield {
                        "type": "message",
                        "topic": request.display_topic or request.topic,
                        "payload": payload_text,
                        "qos": int(message.qos),
                        "retain": bool(message.retain),
                        "truncated": truncated,
                    }
        except Exception:
            yield {
                "type": "error",
                "message": "MQTT broker connection or subscription failed",
            }
        yield {"type": "end"}
