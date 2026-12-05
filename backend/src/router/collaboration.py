import asyncio
import json
import logging
import uuid
from typing import Any
from uuid import UUID

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession

from config import config
from models.db import async_session_factory
from services.websocket_request_service import is_allowed_origin
from services.workspace_collaboration_service import (
    ResourceType,
    acquire_lock,
    get_user_for_session,
    get_workspace_state,
    refresh_connection_locks,
    release_connection_locks,
    release_lock,
    resource_workspace_id,
)
from utils.token_refresh import ensure_fresh_token
from utils.workspace_permissions import require_workspace_access

router = APIRouter(tags=["COLLABORATION"])
MAX_EVENT_BYTES = 4096
logger = logging.getLogger(__name__)


async def _close_policy(websocket: WebSocket) -> None:
    await websocket.close(code=1008)


async def _send_state(websocket: WebSocket, workspace_id: UUID, user_id: UUID) -> dict:
    async with async_session_factory() as db:
        state = await get_workspace_state(workspace_id, user_id, db)
    await websocket.send_json({"type": "state", **state})
    return state


@router.websocket("/workspace/{workspace_id}/collaboration")
async def workspace_collaboration(websocket: WebSocket, workspace_id: UUID):
    if not is_allowed_origin(
        websocket.headers.get("origin"),
        config.websocket_allowed_origins,
        str(config.host),
    ):
        logger.warning("Workspace collaboration WebSocket rejected: origin is not allowed")
        await _close_policy(websocket)
        return

    session_id = websocket.cookies.get(config.session.cookie_name)
    if not session_id:
        logger.warning("Workspace collaboration WebSocket rejected: session cookie is missing")
        await _close_policy(websocket)
        return

    async with async_session_factory() as db:
        user = await get_user_for_session(session_id, db)
        if not user:
            logger.warning("Workspace collaboration WebSocket rejected: session is invalid")
            await _close_policy(websocket)
            return
        try:
            await require_workspace_access(workspace_id, user.id, db)
        except Exception:
            logger.warning("Workspace collaboration WebSocket rejected: workspace access is unavailable")
            await _close_policy(websocket)
            return
        try:
            await ensure_fresh_token(session_id)
        except Exception:
            logger.warning("Workspace collaboration WebSocket rejected: session refresh failed")
            await _close_policy(websocket)
            return
        user_id = user.id

    connection_id = uuid.uuid4()
    await websocket.accept()
    last_state: dict[str, Any] | None = None
    try:
        last_state = await _send_state(websocket, workspace_id, user_id)
        while True:
            event: Any = None
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=1)
                if len(raw.encode("utf-8")) > MAX_EVENT_BYTES:
                    await websocket.send_json(
                        {"type": "error", "code": "event_too_large"}
                    )
                    continue
                try:
                    event = json.loads(raw)
                except json.JSONDecodeError:
                    await websocket.send_json(
                        {"type": "error", "code": "invalid_event"}
                    )
                    continue
            except asyncio.TimeoutError:
                event = None

            async with async_session_factory() as db:
                if event is not None:
                    if not isinstance(event, dict):
                        await websocket.send_json(
                            {"type": "error", "code": "invalid_event"}
                        )
                        continue
                    action = event.get("type")
                    if action == "ping":
                        await refresh_connection_locks(connection_id, db)
                    elif action in {"lock", "unlock"}:
                        resource_type = event.get("resourceType")
                        resource_id = event.get("resourceId")
                        if resource_type not in {
                            "request",
                            "folder",
                            "collection",
                        } or not isinstance(resource_id, str):
                            await websocket.send_json(
                                {"type": "error", "code": "invalid_resource"}
                            )
                            continue
                        try:
                            parsed_id = UUID(resource_id)
                            resource_workspace = await resource_workspace_id(
                                resource_type,
                                parsed_id,
                                user_id,
                                db,
                                write=action == "lock",
                            )
                            if resource_workspace != workspace_id:
                                raise ValueError("Workspace mismatch")
                            if action == "lock":
                                acquired = await acquire_lock(
                                    workspace_id,
                                    resource_type,
                                    parsed_id,
                                    user_id,
                                    connection_id,
                                    db,
                                )
                                await websocket.send_json(
                                    {
                                        "type": (
                                            "lock-granted"
                                            if acquired
                                            else "lock-denied"
                                        ),
                                        "resourceType": resource_type,
                                        "resourceId": resource_id,
                                    }
                                )
                            else:
                                await release_lock(
                                    workspace_id, resource_type, parsed_id, user_id, db
                                )
                        except Exception:
                            await websocket.send_json(
                                {
                                    "type": "error",
                                    "code": "resource_unavailable",
                                    "resourceType": resource_type,
                                    "resourceId": resource_id,
                                }
                            )
                            continue
                    else:
                        await websocket.send_json(
                            {"type": "error", "code": "unknown_event"}
                        )
                        continue

                try:
                    await require_workspace_access(workspace_id, user_id, db)
                except Exception:
                    await websocket.close(code=1008)
                    return
                session_user = await get_user_for_session(session_id, db)
                if not session_user:
                    await websocket.close(code=1008)
                    return
                state = await get_workspace_state(workspace_id, user_id, db)

            if last_state is None or state["locks"] != last_state["locks"]:
                await websocket.send_json({"type": "state", **state})
            if last_state is not None and state["revision"] != last_state["revision"]:
                await websocket.send_json(
                    {"type": "workspace-changed", "revision": state["revision"]}
                )
            last_state = state
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        async with async_session_factory() as db:
            await release_connection_locks(connection_id, db)
