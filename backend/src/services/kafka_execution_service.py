import json
import logging
import re
import ssl
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, Optional
from uuid import UUID

from aiokafka import AIOKafkaConsumer, AIOKafkaProducer
from aiokafka.structs import TopicPartition
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection_environment import CollectionEnvironment
from models.request import Request as DBRequest
from schemas.kafka import KafkaExecutionDTO
from schemas.request import KafkaRequestConfig
from services.variable_resolver import VariableResolver
from utils.workspace_permissions import get_collection_id_for_folder, require_folder_access

logger = logging.getLogger(__name__)
KAFKA_TOPIC_PATTERN = re.compile(r"^[a-zA-Z0-9._-]{1,249}$")
KAFKA_BROKER_PATTERN = re.compile(r"^(?:\[[0-9A-Fa-f:.%]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):([0-9]{1,5})$")
MAX_KAFKA_MESSAGE_BYTES = 1024 * 1024
MAX_RECORDS_PER_POLL = 50
MAX_KAFKA_BOOTSTRAP_SERVERS = 10


@dataclass
class KafkaClientSettings:
    bootstrap_servers: list[str]
    security_protocol: str
    sasl_mechanism: Optional[str]
    sasl_plain_username: Optional[str]
    sasl_plain_password: Optional[str]


@dataclass
class PreparedKafkaRequest:
    settings: KafkaClientSettings
    topic: str
    action: str
    consumer_group: str
    offset: str
    payload: Any


class KafkaExecutionService:
    producer_factory = AIOKafkaProducer
    consumer_factory = AIOKafkaConsumer

    @classmethod
    async def prepare_request(
        cls,
        dto: KafkaExecutionDTO,
        db: AsyncSession,
        user_id: UUID,
        action: Optional[str] = None,
    ) -> PreparedKafkaRequest:
        db_request = await db.get(DBRequest, dto.id)
        if not db_request:
            raise HTTPException(status_code=404, detail="Request not found")
        if (db_request.request_type or "http") != "kafka":
            raise HTTPException(status_code=400, detail="Only Kafka requests can use the Kafka execution endpoint")
        await require_folder_access(db_request.folder_id, user_id, db, write=True)

        try:
            request_config = KafkaRequestConfig.model_validate(db_request.kafka_config or {})
        except Exception as error:
            raise HTTPException(status_code=400, detail="Kafka request configuration is invalid") from error

        selected_action = action or request_config.action
        if selected_action not in {"publish", "consume"}:
            raise HTTPException(status_code=400, detail="Unsupported Kafka action")
        topic = request_config.topic.strip()
        if not topic:
            raise HTTPException(status_code=400, detail="A Kafka topic is required")
        if len(request_config.consumer_group) > 255:
            raise HTTPException(status_code=400, detail="Kafka consumer group is too long")
        if selected_action == "publish" and request_config.payload is None:
            raise HTTPException(status_code=400, detail="A message payload is required for Kafka publishing")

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
                raise HTTPException(status_code=400, detail="Environment not found for this collection")
            environment_variables = await VariableResolver.resolve_environment_variables(
                environment.variables or {}, db, variable_cache, user_id
            )

        resolved_topic = await VariableResolver.resolve_text(
            topic, db, variable_cache, user_id, environment_variables
        )
        if not isinstance(resolved_topic, str) or not KAFKA_TOPIC_PATTERN.fullmatch(resolved_topic) or resolved_topic in {".", ".."}:
            raise HTTPException(status_code=400, detail="Resolved Kafka topic is invalid")

        resolved_payload = await VariableResolver.resolve_structure(
            request_config.payload, db, variable_cache, user_id, environment_variables
        )
        consumer_group = await VariableResolver.resolve_text(
            request_config.consumer_group, db, variable_cache, user_id, environment_variables
        )
        if len(consumer_group.strip()) > 255:
            raise HTTPException(status_code=400, detail="Resolved Kafka consumer group is too long")

        resolved_broker = await VariableResolver.resolve_text(
            request_config.broker, db, variable_cache, user_id, environment_variables
        )
        bootstrap_servers = cls._parse_bootstrap_servers(resolved_broker)
        sasl_username = None
        sasl_password = None
        if request_config.security_protocol.startswith("SASL_"):
            sasl_username = await VariableResolver.resolve_text(
                request_config.sasl_plain_username or "", db, variable_cache, user_id, environment_variables
            )
            sasl_password = await VariableResolver.resolve_text(
                request_config.sasl_plain_password or "", db, variable_cache, user_id, environment_variables
            )
            if not sasl_username or not sasl_password:
                raise HTTPException(status_code=400, detail="Resolved Kafka SASL credentials must not be empty")

        return PreparedKafkaRequest(
            settings=KafkaClientSettings(
                bootstrap_servers=bootstrap_servers,
                security_protocol=request_config.security_protocol,
                sasl_mechanism=request_config.sasl_mechanism,
                sasl_plain_username=sasl_username,
                sasl_plain_password=sasl_password,
            ),
            topic=resolved_topic,
            action=selected_action,
            consumer_group=consumer_group.strip(),
            offset=request_config.offset,
            payload=resolved_payload,
        )

    @staticmethod
    def _parse_bootstrap_servers(value: str) -> list[str]:
        servers = [server.strip() for server in value.split(",") if server.strip()]
        if not servers or len(servers) > MAX_KAFKA_BOOTSTRAP_SERVERS:
            raise HTTPException(status_code=400, detail="Enter between 1 and 10 Kafka bootstrap addresses")
        for server in servers:
            match = KAFKA_BROKER_PATTERN.fullmatch(server)
            if not match or not 1 <= int(match.group(1)) <= 65535:
                raise HTTPException(
                    status_code=400,
                    detail="Invalid Kafka bootstrap address; use host:port entries separated by commas",
                )
        return servers

    @staticmethod
    def _client_options(settings: KafkaClientSettings) -> Dict[str, Any]:
        options: Dict[str, Any] = {
            "bootstrap_servers": settings.bootstrap_servers,
            "client_id": "yaata",
            "security_protocol": settings.security_protocol,
        }
        if settings.security_protocol in {"SSL", "SASL_SSL"}:
            options["ssl_context"] = ssl.create_default_context()
        if settings.sasl_mechanism:
            options["sasl_mechanism"] = settings.sasl_mechanism
        if settings.sasl_plain_username:
            options["sasl_plain_username"] = settings.sasl_plain_username
        if settings.sasl_plain_password:
            options["sasl_plain_password"] = settings.sasl_plain_password
        return options

    @classmethod
    async def publish(cls, request: PreparedKafkaRequest) -> Dict[str, Any]:
        if request.action != "publish":
            raise HTTPException(status_code=400, detail="This Kafka request is configured for consuming")
        payload = request.payload
        value = payload if isinstance(payload, bytes) else (
            payload.encode("utf-8") if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        )
        if len(value) > MAX_KAFKA_MESSAGE_BYTES:
            raise HTTPException(status_code=413, detail="Kafka messages are limited to 1 MiB")

        producer = None
        started = False
        try:
            producer = cls.producer_factory(**cls._client_options(request.settings))
            await producer.start()
            started = True
            metadata = await producer.send_and_wait(request.topic, value)
            return {"topic": metadata.topic, "partition": metadata.partition, "offset": metadata.offset}
        except HTTPException:
            raise
        except Exception as error:
            logger.warning("Kafka publish failed for saved request")
            raise HTTPException(status_code=502, detail="Kafka broker connection or publish failed") from error
        finally:
            if started and producer is not None:
                try:
                    await producer.stop()
                except Exception:
                    logger.warning("Kafka producer cleanup failed")

    @classmethod
    async def start_consumer(cls, request: PreparedKafkaRequest) -> AIOKafkaConsumer:
        if request.action != "consume":
            raise HTTPException(status_code=400, detail="This Kafka request is configured for publishing")
        options = cls._client_options(request.settings)
        options.update({
            "group_id": request.consumer_group or None,
            "auto_offset_reset": request.offset,
            "enable_auto_commit": False,
            "max_partition_fetch_bytes": MAX_KAFKA_MESSAGE_BYTES,
            "fetch_max_bytes": MAX_KAFKA_MESSAGE_BYTES * 5,
        })
        consumer = None
        try:
            consumer = cls.consumer_factory(*(request.topic,) if request.consumer_group else (), **options)
            await consumer.start()
            if not request.consumer_group:
                partitions = await consumer.partitions_for_topic(request.topic)
                if not partitions:
                    raise RuntimeError("No Kafka partitions are available for this topic")
                topic_partitions = [TopicPartition(request.topic, partition) for partition in partitions]
                consumer.assign(topic_partitions)
                if request.offset == "earliest":
                    await consumer.seek_to_beginning(*topic_partitions)
                else:
                    await consumer.seek_to_end(*topic_partitions)
        except Exception as error:
            if consumer is not None:
                try:
                    await consumer.stop()
                except Exception:
                    pass
            logger.warning("Kafka consumer startup failed for saved request")
            raise HTTPException(status_code=502, detail="Kafka broker connection or subscription failed") from error
        return consumer

    @classmethod
    async def consume_records(cls, consumer: AIOKafkaConsumer) -> AsyncIterator[Dict[str, Any]]:
        while True:
            records = await consumer.getmany(timeout_ms=1000, max_records=MAX_RECORDS_PER_POLL)
            for partition, messages in records.items():
                for message in messages:
                    value = message.value or b""
                    truncated = len(value) > MAX_KAFKA_MESSAGE_BYTES
                    text = value[:MAX_KAFKA_MESSAGE_BYTES].decode("utf-8", errors="replace")
                    yield {
                        "type": "message",
                        "value": text,
                        "partition": message.partition,
                        "offset": message.offset,
                        "timestamp": message.timestamp,
                        "truncated": truncated,
                    }