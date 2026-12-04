import asyncio
import json
import logging
from typing import AsyncIterator

import anyio
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from models.db import get_db
from models.user import User
from schemas.mqtt import MqttExecutionDTO
from services.mqtt_execution_service import MqttExecutionService
from utils.current_user import get_current_user

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/mqtt", tags=["MQTT"])
MAX_ACTIVE_SUBSCRIPTIONS = 8
active_subscriptions = 0
subscription_lock = asyncio.Lock()


def _frame(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode(
        "utf-8"
    )


class MqttStreamingResponse(StreamingResponse):
    async def stream_response(self, send):
        try:
            await super().stream_response(send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.body_iterator.aclose()


@router.post("/publish")
async def publish_message(
    dto: MqttExecutionDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    prepared = await MqttExecutionService.prepare_request(dto, db, user.id)
    return await MqttExecutionService.publish(prepared)


@router.post("/subscribe")
async def subscribe_messages(
    dto: MqttExecutionDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    prepared = await MqttExecutionService.prepare_request(dto, db, user.id)
    if prepared.action != "subscribe":
        raise HTTPException(
            status_code=400, detail="This MQTT request is configured for publishing"
        )

    async def stream() -> AsyncIterator[bytes]:
        global active_subscriptions
        acquired = False
        try:
            async with subscription_lock:
                if active_subscriptions < MAX_ACTIVE_SUBSCRIPTIONS:
                    active_subscriptions += 1
                    acquired = True
            if not acquired:
                yield _frame(
                    {
                        "type": "error",
                        "message": "The MQTT subscription limit has been reached",
                    }
                )
                yield _frame({"type": "end"})
                return
            async for frame in MqttExecutionService.subscribe(prepared):
                yield _frame(frame)
        except Exception:
            logger.warning("MQTT subscription stream failed")
            yield _frame({"type": "error", "message": "MQTT subscription failed"})
            yield _frame({"type": "end"})
        finally:
            if acquired:
                async with subscription_lock:
                    active_subscriptions -= 1

    return MqttStreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
