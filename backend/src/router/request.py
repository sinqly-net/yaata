import uuid
from datetime import datetime
from typing import List, Union
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.db import get_db
from models.folder import Folder
from models.request import Request as DBRequest
from models.request_history import RequestHistory
from models.user import User
from schemas.request import RequestDTO, RequestCreateDTO, RequestUpdateDTO
from schemas.request_execute import RequestExecuteDTO
from schemas.request_history import RequestHistoryDTO
from services.request_execution_service import RequestExecutionService
from utils.current_user import get_current_user
from utils.workspace_permissions import get_collection_id_for_folder, require_folder_access
from services.workspace_collaboration_service import ensure_resource_unlocked

router = APIRouter(prefix="/request", tags=["REQUEST"])


class RequestStreamingResponse(StreamingResponse):
    async def stream_response(self, send):
        try:
            await super().stream_response(send)
        finally:
            # Starlette can stop while the generator is suspended at a yield.
            with anyio.CancelScope(shield=True):
                await self.body_iterator.aclose()


@router.post("", response_model=RequestDTO)
async def create_request(
    dto: RequestCreateDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Creates a new HTTP request in a designated folder.
    """
    name = dto.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Request name cannot be empty")

    folder = await db.get(Folder, dto.folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Target folder not found")
    await require_folder_access(folder.id, user.id, db, write=True)
    collection_id = await get_collection_id_for_folder(folder.id, db)
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    await ensure_resource_unlocked("folder", folder.id, user.id, db)

    method_val = dto.method.value if hasattr(dto.method, 'value') else (dto.method or "GET")

    new_req = DBRequest(
        id=uuid.uuid4(),
        name=name,
        url=dto.url or "",
        method=method_val.upper(),
        headers=dto.headers,
        query_params=dto.query_params,
        body=dto.body,
        request_type=dto.request_type.value,
        kafka_config=dto.kafka_config.model_dump(mode="json") if dto.kafka_config else None,
        mqtt_config=dto.mqtt_config.model_dump(mode="json") if dto.mqtt_config else None,
        folder_id=dto.folder_id,
        created_at=datetime.now(),
        updated_at=datetime.now()
    )
    db.add(new_req)
    await db.commit()
    await db.refresh(new_req)
    return new_req


@router.post("/execute", response_model=RequestHistoryDTO)
async def execute_request(
    dto: RequestExecuteDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Executes an HTTP request securely from the backend and persists results & snapshot in DB.
    """
    return await RequestExecutionService.execute_request(dto, db, user.id)


@router.post("/execute/stream")
async def execute_request_stream(
    dto: RequestExecuteDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    stream = await RequestExecutionService.prepare_stream(dto, db, user.id)
    return RequestStreamingResponse(
        stream,
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/{request_id}/history", response_model=List[RequestHistoryDTO])
async def get_request_history(
    request_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Fetches execution history for a given request.
    """
    return await RequestExecutionService.get_history_for_request(request_id, db, user.id)


@router.get("/{request_id}", response_model=RequestDTO)
async def get_request(
    request_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    request = await db.get(DBRequest, request_id)
    if not request:
        raise HTTPException(status_code=404, detail="Request not found")
    await require_folder_access(request.folder_id, user.id, db)
    return request


@router.get("/history/{history_id}", response_model=RequestHistoryDTO)
async def get_history_detail(
    history_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Fetches a specific execution history record.
    """
    item = await RequestExecutionService.get_history_by_id(history_id, db, user.id)
    if not item:
        raise HTTPException(status_code=404, detail="History record not found")
    return item


@router.put("/{request_id}", response_model=RequestDTO)
async def update_request(
    request_id: UUID,
    dto: Union[RequestUpdateDTO, RequestExecuteDTO],
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Updates request parameters (name, method, url, headers, query_params, body, folder_id).
    """
    db_req = await db.get(DBRequest, request_id)
    if not db_req:
        raise HTTPException(status_code=404, detail="Request not found")
    await require_folder_access(db_req.folder_id, user.id, db, write=True)
    collection_id = await get_collection_id_for_folder(db_req.folder_id, db)
    target_folder = None
    target_collection_id = None
    if hasattr(dto, 'folder_id') and dto.folder_id is not None:
        target_folder = await db.get(Folder, dto.folder_id)
        if not target_folder:
            raise HTTPException(status_code=404, detail="Target folder not found")
        await require_folder_access(target_folder.id, user.id, db, write=True)
        target_collection_id = await get_collection_id_for_folder(target_folder.id, db)

    for current_collection_id in sorted({value for value in (collection_id, target_collection_id) if value}, key=str):
        await ensure_resource_unlocked("collection", current_collection_id, user.id, db)
    folder_ids_to_lock = {db_req.folder_id}
    if target_folder:
        folder_ids_to_lock.add(target_folder.id)
    for folder_id in sorted(folder_ids_to_lock, key=str):
        await ensure_resource_unlocked("folder", folder_id, user.id, db)

    await ensure_resource_unlocked("request", db_req.id, user.id, db)

    if dto.name is not None:
        db_req.name = dto.name.strip()
    if dto.url is not None:
        db_req.url = dto.url
    if dto.method is not None:
        method_str = dto.method.value if hasattr(dto.method, 'value') else str(dto.method)
        db_req.method = method_str.upper()
    if dto.request_type is not None:
        db_req.request_type = dto.request_type.value
    if dto.headers is not None:
        db_req.headers = dto.headers
    if dto.query_params is not None:
        db_req.query_params = dto.query_params
    if dto.body is not None:
        db_req.body = dto.body
    if getattr(dto, "kafka_config", None) is not None:
        db_req.kafka_config = dto.kafka_config.model_dump(mode="json")
    if getattr(dto, "mqtt_config", None) is not None:
        db_req.mqtt_config = dto.mqtt_config.model_dump(mode="json")
    if hasattr(dto, 'folder_id') and dto.folder_id is not None:
        db_req.folder_id = dto.folder_id

    db_req.updated_at = datetime.now()
    await db.commit()
    await db.refresh(db_req)
    return db_req


@router.post("/{request_id}/duplicate", response_model=RequestDTO)
async def duplicate_request(
    request_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Duplicates an existing request within the same folder.
    """
    orig = await db.get(DBRequest, request_id)
    if not orig:
        raise HTTPException(status_code=404, detail="Request not found")
    await require_folder_access(orig.folder_id, user.id, db, write=True)
    collection_id = await get_collection_id_for_folder(orig.folder_id, db)
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    await ensure_resource_unlocked("folder", orig.folder_id, user.id, db)

    clone = DBRequest(
        id=uuid.uuid4(),
        name=f"{orig.name} (Kopie)",
        url=orig.url,
        method=orig.method,
        headers=orig.headers,
        query_params=orig.query_params,
        body=orig.body,
        request_type=orig.request_type or "http",
        kafka_config=orig.kafka_config,
        mqtt_config=orig.mqtt_config,
        folder_id=orig.folder_id,
        created_at=datetime.now(),
        updated_at=datetime.now()
    )
    db.add(clone)
    await db.commit()
    await db.refresh(clone)
    return clone


@router.delete("/{request_id}")
async def delete_request(
    request_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Deletes a request and its execution history.
    """
    db_req = await db.get(DBRequest, request_id)
    if not db_req:
        raise HTTPException(status_code=404, detail="Request not found")
    await require_folder_access(db_req.folder_id, user.id, db, write=True)
    collection_id = await get_collection_id_for_folder(db_req.folder_id, db)
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    await ensure_resource_unlocked("folder", db_req.folder_id, user.id, db)
    await ensure_resource_unlocked("request", db_req.id, user.id, db)

    histories_res = await db.execute(select(RequestHistory).where(RequestHistory.request_id == request_id))
    for hist in histories_res.scalars().all():
        await db.delete(hist)

    await db.delete(db_req)
    await db.commit()
    return {"message": "Request deleted successfully", "id": request_id}
