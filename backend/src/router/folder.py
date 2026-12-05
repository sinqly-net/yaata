import uuid
import hashlib
from datetime import datetime
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, and_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from models.db import get_db
from models.folder import Folder
from models.request import Request
from models.request_history import RequestHistory
from models.user import User
from schemas.folder import (
    FolderDTO,
    FolderCreateDTO,
    FolderUpdateDTO,
    OpenApiLinkDTO,
    OpenApiSyncDTO,
)
from utils.current_user import get_current_user
from utils.workspace_permissions import (
    get_collection_id_for_folder,
    require_collection_access,
    require_folder_access,
)
from services.workspace_collaboration_service import ensure_resource_unlocked

router = APIRouter(prefix="/folder", tags=["FOLDER"])


def _validate_openapi_url(url: str) -> str:
    value = url.strip()
    try:
        parsed = urlsplit(value)
        valid_port = parsed.port is None or 1 <= parsed.port <= 65535
    except ValueError:
        valid_port = False
        parsed = urlsplit("")
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or not valid_port:
        raise HTTPException(status_code=400, detail="OpenAPI URL must be a valid HTTP(S) URL without credentials")
    return value


async def _get_openapi_folder(folder_id: UUID, user: User, db: AsyncSession, *, write: bool = True) -> Folder:
    folder = await db.get(Folder, folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    await require_folder_access(folder.id, user.id, db, write=write)
    return folder


def _openapi_key(source_url: str, tag: str, method: str, path: str) -> str:
    value = "\0".join((source_url, tag, method.upper(), path))
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


async def _get_descendant_folder_ids(folder_id: UUID, db: AsyncSession) -> set[UUID]:
    folder_ids = {folder_id}
    frontier = [folder_id]
    while frontier:
        result = await db.execute(select(Folder.id).where(Folder.parent_id.in_(frontier)))
        children = list(result.scalars().all())
        new_children = [child_id for child_id in children if child_id not in folder_ids]
        folder_ids.update(new_children)
        frontier = new_children
    return folder_ids


async def _ensure_folder_tree_unlocked(folder_id: UUID, user_id: UUID, db: AsyncSession) -> None:
    folder_ids = await _get_descendant_folder_ids(folder_id, db)
    collection_id = await get_collection_id_for_folder(folder_id, db)
    await ensure_resource_unlocked("collection", collection_id, user_id, db)
    for current_folder_id in sorted(folder_ids, key=str):
        await ensure_resource_unlocked("folder", current_folder_id, user_id, db)
    request_result = await db.execute(select(Request.id).where(Request.folder_id.in_(folder_ids)))
    for request_id in sorted(request_result.scalars().all(), key=str):
        await ensure_resource_unlocked("request", request_id, user_id, db)


async def _clear_openapi_mappings(folder_id: UUID, db: AsyncSession, updated_at: datetime) -> None:
    folder_ids = await _get_descendant_folder_ids(folder_id, db)
    folder_result = await db.execute(
        select(Folder).where(
            Folder.id.in_(folder_ids),
            Folder.id != folder_id,
            Folder.openapi_tag.is_not(None),
        )
    )
    for tag_folder in folder_result.scalars().all():
        tag_folder.openapi_tag = None
        tag_folder.updated_at = updated_at

    request_result = await db.execute(
        select(Request).where(
            Request.folder_id.in_(folder_ids),
            Request.openapi_key.is_not(None),
        )
    )
    for request in request_result.scalars().all():
        request.openapi_key = None
        request.updated_at = updated_at


@router.put("/{folder_id}/openapi", response_model=FolderDTO)
async def link_openapi(
    folder_id: UUID,
    data: OpenApiLinkDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    folder = await _get_openapi_folder(folder_id, user, db)
    await _ensure_folder_tree_unlocked(folder.id, user.id, db)
    new_url = _validate_openapi_url(data.url)
    now = datetime.now()
    if folder.openapi_source_url and folder.openapi_source_url != new_url:
        await _clear_openapi_mappings(folder.id, db, now)
    folder.openapi_url = new_url
    folder.openapi_source_url = new_url
    folder.updated_at = now
    await db.commit()
    await db.refresh(folder)
    return folder


@router.delete("/{folder_id}/openapi", response_model=FolderDTO)
async def unlink_openapi(
    folder_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    folder = await _get_openapi_folder(folder_id, user, db)
    await _ensure_folder_tree_unlocked(folder.id, user.id, db)
    folder.openapi_url = None
    folder.updated_at = datetime.now()
    await db.commit()
    await db.refresh(folder)
    return folder


@router.post("/{folder_id}/openapi/sync")
async def sync_openapi(
    folder_id: UUID,
    data: OpenApiSyncDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    folder = await _get_openapi_folder(folder_id, user, db)
    await _ensure_folder_tree_unlocked(folder.id, user.id, db)
    if not folder.openapi_url:
        raise HTTPException(status_code=400, detail="Folder has no linked OpenAPI URL")

    folder_ids = await _get_descendant_folder_ids(folder.id, db)
    operations_by_key: dict[str, tuple[str, object]] = {}
    for operation in data.operations:
        method = operation.method.upper()
        if method not in {"GET", "PUT", "POST", "DELETE", "PATCH", "HEAD", "OPTIONS", "TRACE", "CONNECT"}:
            raise HTTPException(status_code=400, detail=f"Unsupported HTTP method: {method}")
        if not operation.path.startswith("/"):
            raise HTTPException(status_code=400, detail="OpenAPI operation paths must start with /")
        request_url = _validate_openapi_url(operation.url)
        tags = list(dict.fromkeys(tag.strip() for tag in operation.tags if tag.strip())) or ["__untagged__"]
        for tag in tags:
            key = _openapi_key(folder.openapi_url, tag, method, operation.path)
            operations_by_key[key] = (tag, operation.model_copy(update={"method": method, "url": request_url}))

    existing_requests: dict[str, Request] = {}
    if operations_by_key:
        result = await db.execute(
            select(Request).where(
                Request.folder_id.in_(folder_ids),
                Request.openapi_key.in_(operations_by_key.keys()),
            )
        )
        for request in result.scalars().all():
            existing_requests.setdefault(request.openapi_key, request)

    created = 0
    updated = 0
    unchanged = 0
    now = datetime.now()
    try:
        tag_folders: dict[str, Folder] = {}
        for key, (tag, operation) in operations_by_key.items():
            tag_folder = tag_folders.get(tag)
            if tag_folder is None:
                result = await db.execute(
                    select(Folder).where(Folder.parent_id == folder.id, Folder.openapi_tag == tag)
                )
                tag_folder = result.scalars().first()
                if tag_folder is None:
                    tag_name = "Ohne Tag" if tag == "__untagged__" else tag
                    tag_folder = Folder(
                        id=uuid.uuid4(),
                        name=tag_name,
                        parent_id=folder.id,
                        collection_id=None,
                        openapi_tag=tag,
                        created_at=now,
                        updated_at=now,
                    )
                    db.add(tag_folder)
                    await db.flush()
                tag_folders[tag] = tag_folder

            request = existing_requests.get(key)
            values = {
                "name": operation.name.strip() or f"{operation.method} {operation.path}",
                "url": operation.url,
                "method": operation.method,
                "headers": operation.headers or [],
                "query_params": operation.query_params or [],
                "body": operation.body,
            }
            if request is None:
                request = Request(
                    id=uuid.uuid4(),
                    folder_id=tag_folder.id,
                    openapi_key=key,
                    created_at=now,
                    updated_at=now,
                    **values,
                )
                db.add(request)
                existing_requests[key] = request
                created += 1
                continue

            changed = False
            for field, value in values.items():
                if getattr(request, field) != value:
                    setattr(request, field, value)
                    changed = True
            if changed:
                request.updated_at = now
                updated += 1
            else:
                unchanged += 1

        await db.commit()
    except Exception:
        await db.rollback()
        raise

    return {"created": created, "updated": updated, "unchanged": unchanged}


@router.post("", response_model=FolderDTO)
async def create_folder(
    data: FolderCreateDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Creates a new folder either at the collection root or as a child of another folder.
    """
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Folder name cannot be empty")

    if bool(data.collection_id) == bool(data.parent_id):
        raise HTTPException(status_code=400, detail="Provide either collection_id or parent_id")

    parent_folder = None
    if data.parent_id:
        parent_folder = await db.get(Folder, data.parent_id)
        if not parent_folder:
            raise HTTPException(status_code=404, detail="Parent folder not found")
        await require_folder_access(parent_folder.id, user.id, db, write=True)
        collection_id = await get_collection_id_for_folder(parent_folder.id, db)
    else:
        await require_collection_access(data.collection_id, user.id, db, write=True)
        collection_id = data.collection_id
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    if parent_folder:
        await ensure_resource_unlocked("folder", parent_folder.id, user.id, db)

    folder = Folder(
        id=uuid.uuid4(),
        name=name,
        collection_id=data.collection_id if not data.parent_id else None,
        parent_id=data.parent_id,
        created_at=datetime.now(),
        updated_at=datetime.now()
    )
    db.add(folder)
    await db.commit()

    res = await db.execute(
        select(Folder)
        .where(Folder.id == folder.id)
        .options(
            selectinload(Folder.folders),
            selectinload(Folder.requests)
        )
    )
    created = res.scalar_one()
    return created


@router.put("/{folder_id}", response_model=FolderDTO)
async def update_folder(
    folder_id: UUID,
    data: FolderUpdateDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Updates a folder's name.
    """
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Folder name cannot be empty")

    folder = await db.get(Folder, folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    await require_folder_access(folder.id, user.id, db, write=True)
    collection_id = await get_collection_id_for_folder(folder.id, db)
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    await ensure_resource_unlocked("folder", folder.id, user.id, db)

    folder.name = name
    folder.updated_at = datetime.now()
    await db.commit()
    await db.refresh(folder)
    return folder


async def _delete_folder_recursive(folder: Folder, db: AsyncSession):
    """
    Recursively deletes a folder, all its child folders, requests, and history.
    """
    # Load children
    child_folders_res = await db.execute(select(Folder).where(Folder.parent_id == folder.id))
    child_folders = child_folders_res.scalars().all()
    for child in child_folders:
        await _delete_folder_recursive(child, db)

    # Load and delete requests
    requests_res = await db.execute(select(Request).where(Request.folder_id == folder.id))
    requests = requests_res.scalars().all()
    for req in requests:
        # Delete history
        histories_res = await db.execute(select(RequestHistory).where(RequestHistory.request_id == req.id))
        for hist in histories_res.scalars().all():
            await db.delete(hist)
        await db.delete(req)

    await db.delete(folder)


@router.delete("/{folder_id}")
async def delete_folder(
    folder_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Deletes a folder and all its contents (requests and subfolders).
    """
    folder = await db.get(Folder, folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    await require_folder_access(folder.id, user.id, db, write=True)
    await _ensure_folder_tree_unlocked(folder.id, user.id, db)

    await _delete_folder_recursive(folder, db)
    await db.commit()
    return {"message": "Folder deleted successfully", "id": folder_id}


@router.post("/{folder_id}/dissolve")
async def dissolve_folder(
    folder_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Dissolves a folder by moving its child requests and subfolders up to the parent level,
    then deleting the folder.
    """
    folder = await db.get(Folder, folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    await require_folder_access(folder.id, user.id, db, write=True)
    await _ensure_folder_tree_unlocked(folder.id, user.id, db)

    # Fetch child folders and requests
    child_folders_res = await db.execute(select(Folder).where(Folder.parent_id == folder.id))
    child_folders = child_folders_res.scalars().all()

    requests_res = await db.execute(select(Request).where(Request.folder_id == folder.id))
    requests = requests_res.scalars().all()

    if folder.parent_id:
        target_folder_id = folder.parent_id
        for req in requests:
            req.folder_id = target_folder_id
        for child in child_folders:
            child.parent_id = target_folder_id
    elif folder.collection_id:
        # It's a root folder in collection
        target_collection_id = folder.collection_id
        for child in child_folders:
            child.parent_id = None
            child.collection_id = target_collection_id

        if requests:
            if child_folders:
                # Move requests to the first child folder which now becomes root
                for req in requests:
                    req.folder_id = child_folders[0].id
            else:
                # Find another sibling root folder in the same collection
                sibling_res = await db.execute(
                    select(Folder).where(
                        and_(
                            Folder.collection_id == target_collection_id,
                            Folder.id != folder.id
                        )
                    )
                )
                sibling = sibling_res.scalars().first()
                if sibling:
                    for req in requests:
                        req.folder_id = sibling.id
                else:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot dissolve the only folder with requests. Delete it or create another folder first."
                    )

    await db.delete(folder)
    await db.commit()
    return {"message": "Folder dissolved successfully", "id": folder_id}
