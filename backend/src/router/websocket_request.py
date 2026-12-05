import logging
from datetime import datetime
from typing import Dict, Optional
from uuid import UUID

from fastapi import APIRouter, WebSocket
from sqlalchemy import select

from config import config
from models.collection_environment import CollectionEnvironment
from models.db import async_session_factory
from models.request import Request as DBRequest
from models.session import Session as DBSession
from services.variable_resolver import VariableResolver
from services.websocket_request_service import (
    _active_connections,
    is_allowed_origin,
    open_upstream,
    relay_messages,
    resolve_websocket_target,
    websocket_headers,
)
from utils.token_refresh import ensure_fresh_token
from utils.workspace_permissions import get_collection_id_for_folder, require_folder_access

router = APIRouter(tags=["REQUEST"])
logger = logging.getLogger(__name__)


async def _close_policy(websocket: WebSocket) -> None:
    await websocket.close(code=1008)


@router.websocket("/request/{request_id}/websocket")
async def request_websocket(
    websocket: WebSocket,
    request_id: UUID,
    environment_id: Optional[UUID] = None,
):
    if not is_allowed_origin(
        websocket.headers.get("origin"),
        config.websocket_allowed_origins,
        str(config.host),
    ):
        logger.warning("Request WebSocket rejected: origin is not allowed")
        await _close_policy(websocket)
        return

    session_id = websocket.cookies.get(config.session.cookie_name)
    if not session_id:
        logger.warning("Request WebSocket rejected: session cookie is missing")
        await _close_policy(websocket)
        return

    try:
        async with async_session_factory() as db:
            session = await db.get(DBSession, session_id)
            if not session or session.expires_at < datetime.now():
                logger.warning("Request WebSocket rejected: session is invalid or expired")
                await _close_policy(websocket)
                return
            user_id = session.user_id
            await ensure_fresh_token(session_id)

            request = await db.get(DBRequest, request_id)
            if not request or request.request_type != "websocket":
                logger.warning("Request WebSocket rejected: request is unavailable")
                await _close_policy(websocket)
                return
            try:
                await require_folder_access(request.folder_id, user_id, db, write=True)
            except Exception:
                logger.warning("Request WebSocket rejected: write access is unavailable")
                await _close_policy(websocket)
                return

            environment_variables: Dict[str, str] = {}
            var_cache = {}
            if environment_id:
                collection_id = await get_collection_id_for_folder(request.folder_id, db)
                environment_result = await db.execute(
                    select(CollectionEnvironment).where(
                        CollectionEnvironment.id == environment_id,
                        CollectionEnvironment.collection_id == collection_id,
                        CollectionEnvironment.user_id == user_id,
                    )
                )
                environment = environment_result.scalar_one_or_none()
                if not environment:
                    raise PermissionError("Environment not found")
                environment_variables = await VariableResolver.resolve_environment_variables(
                    environment.variables or {}, db, var_cache, user_id
                )

            resolved_url = await VariableResolver.resolve_text(
                request.url or "", db, var_cache, user_id, environment_variables
            )
            resolved_headers = await VariableResolver.resolve_structure(
                request.headers, db, var_cache, user_id, environment_variables
            )
            target_url = resolved_url.strip()
            headers = websocket_headers(resolved_headers)
            allowed_hosts = config.websocket_allowed_hosts
    except Exception:
        logger.warning("Request WebSocket rejected: request or environment validation failed")
        await _close_policy(websocket)
        return

    await websocket.accept()
    try:
        _, resolved_ips, port = await resolve_websocket_target(target_url, allowed_hosts)
    except ValueError as error:
        await websocket.send_json({"type": "error", "message": str(error)})
        await websocket.close(code=1008)
        return

    async with _active_connections:
        upstream = None
        for resolved_ip in resolved_ips:
            try:
                upstream = await open_upstream(target_url, resolved_ip, port, headers)
                break
            except Exception:
                continue
        if not upstream:
            await websocket.send_json({"type": "error", "message": "Die Verbindung zum Zielserver konnte nicht hergestellt werden."})
            await websocket.close(code=1011)
            return

        try:
            async def resolve_message(message: str) -> str:
                async with async_session_factory() as message_db:
                    return await VariableResolver.resolve_text(
                        message,
                        message_db,
                        {},
                        user_id,
                        environment_variables,
                    )

            await relay_messages(websocket, upstream, resolve_message)
        finally:
            try:
                await websocket.close(code=1000)
            except Exception:
                pass