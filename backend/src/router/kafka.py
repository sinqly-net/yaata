import json
import logging
from typing import AsyncIterator

import anyio
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from models.db import get_db
from models.user import User
from schemas.kafka import KafkaExecutionDTO
from services.kafka_execution_service import KafkaExecutionService
from utils.current_user import get_current_user

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/kafka", tags=["KAFKA"])
MAX_ACTIVE_CONSUMERS = 8
active_consumers = 0


def _frame(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


class KafkaStreamingResponse(StreamingResponse):
    async def stream_response(self, send):
        try:
            await super().stream_response(send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.body_iterator.aclose()


@router.post("/publish")
async def publish_message(
    dto: KafkaExecutionDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    prepared = await KafkaExecutionService.prepare_request(dto, db, user.id)
    return await KafkaExecutionService.publish(prepared)


@router.post("/consume")
async def consume_messages(
    dto: KafkaExecutionDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    prepared = await KafkaExecutionService.prepare_request(dto, db, user.id)
    if prepared.action != "consume":
        raise HTTPException(status_code=400, detail="This Kafka request is configured for publishing")

    async def stream() -> AsyncIterator[bytes]:
        global active_consumers
        consumer = None
        acquired = False
        try:
            if active_consumers >= MAX_ACTIVE_CONSUMERS:
                yield _frame({"type": "error", "message": "The Kafka consumer limit has been reached"})
                return
            active_consumers += 1
            acquired = True
            consumer = await KafkaExecutionService.start_consumer(prepared)
            yield _frame({"type": "start", "topic": prepared.topic})
            async for record in KafkaExecutionService.consume_records(consumer):
                yield _frame(record)
        except HTTPException as error:
            yield _frame({"type": "error", "message": error.detail})
            yield _frame({"type": "end"})
        except Exception as error:
            logger.warning("Kafka consume stream failed")
            yield _frame({"type": "error", "message": "Kafka consumer connection or read failed"})
            yield _frame({"type": "end"})
        finally:
            if consumer is not None:
                try:
                    await consumer.stop()
                except Exception:
                    logger.warning("Kafka consumer cleanup failed")
            if acquired:
                active_consumers -= 1

    return KafkaStreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )