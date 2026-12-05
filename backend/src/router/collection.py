import uuid
from datetime import datetime
from typing import Union
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection import Collection
from models.collection_environment import CollectionEnvironment
from models.db import get_db
from models.folder import Folder
from models.request import Request
from models.user import User
from schemas.collection import (
    CollectionCreateDTO,
    CollectionDTO,
    CollectionEnvironmentsDTO,
    CollectionEnvironmentsUpdateDTO,
    CollectionReorderDTO,
)
from utils.current_user import get_current_user
from utils.workspace_permissions import (
    get_collection_id_for_folder,
    require_collection_access,
    require_workspace_access,
)
from services.workspace_collaboration_service import ensure_resource_unlocked

router = APIRouter(prefix="/collection", tags=["COLLECTION"])


@router.post("", response_model=CollectionDTO)
async def create_collection(
    data: CollectionCreateDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Collection name cannot be empty")

    await require_workspace_access(data.workspace_id, user.id, db, write=True)
    collection = Collection(
        id=uuid.uuid4(),
        name=name,
        workspace_id=data.workspace_id,
        folders=[],
        created_at=datetime.now(),
        updated_at=datetime.now(),
    )
    db.add(collection)
    await db.commit()
    return collection


@router.get("/{collection_id}/environments", response_model=CollectionEnvironmentsDTO)
async def get_collection_environments(
    collection_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_collection_access(collection_id, user.id, db)
    result = await db.execute(
        select(CollectionEnvironment)
        .where(
            CollectionEnvironment.collection_id == collection_id,
            CollectionEnvironment.user_id == user.id,
        )
        .order_by(CollectionEnvironment.created_at, CollectionEnvironment.id)
    )
    return {
        "environments": [
            {"id": environment.id, "name": environment.name, "variables": environment.variables}
            for environment in result.scalars().all()
        ]
    }


@router.put("/{collection_id}/environments", response_model=CollectionEnvironmentsDTO)
async def update_collection_environments(
    collection_id: UUID,
    data: CollectionEnvironmentsUpdateDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_collection_access(collection_id, user.id, db)
    result = await db.execute(
        select(CollectionEnvironment).where(
            CollectionEnvironment.collection_id == collection_id,
            CollectionEnvironment.user_id == user.id,
        )
    )
    existing_environments = list(result.scalars().all())
    existing_by_id = {environment.id: environment for environment in existing_environments}
    submitted_ids = {environment.id for environment in data.environments}

    if submitted_ids:
        result = await db.execute(
            select(CollectionEnvironment.id).where(CollectionEnvironment.id.in_(submitted_ids))
        )
        existing_ids = set(result.scalars().all())
        if existing_ids - set(existing_by_id):
            raise HTTPException(status_code=400, detail="Invalid environment ID")

    now = datetime.now()
    for environment in data.environments:
        existing = existing_by_id.get(environment.id)
        if existing:
            existing.name = environment.name
            existing.variables = environment.variables
            existing.updated_at = now
        else:
            db.add(CollectionEnvironment(
                id=environment.id,
                collection_id=collection_id,
                user_id=user.id,
                name=environment.name,
                variables=environment.variables,
                created_at=now,
                updated_at=now,
            ))

    for environment in existing_environments:
        if environment.id not in submitted_ids:
            await db.delete(environment)

    await db.commit()
    return {
        "environments": [
            {"id": environment.id, "name": environment.name, "variables": environment.variables}
            for environment in data.environments
        ]
    }


def _order_key(item: Union[Folder, Request]):
    sort_order = item.sort_order
    return (
        sort_order is None,
        sort_order if sort_order is not None else 0,
        0 if isinstance(item, Folder) else 1,
        item.created_at,
        str(item.id),
    )


async def _get_ordered_siblings(
    collection_id: UUID,
    parent_folder_id: UUID | None,
    db: AsyncSession,
) -> list[Union[Folder, Request]]:
    if parent_folder_id is None:
        folder_result = await db.execute(
            select(Folder).where(
                Folder.collection_id == collection_id,
                Folder.parent_id.is_(None),
            )
        )
        folders = list(folder_result.scalars().all())
        requests: list[Request] = []
    else:
        folder_result = await db.execute(select(Folder).where(Folder.parent_id == parent_folder_id))
        request_result = await db.execute(select(Request).where(Request.folder_id == parent_folder_id))
        folders = list(folder_result.scalars().all())
        requests = list(request_result.scalars().all())

    return sorted([*folders, *requests], key=_order_key)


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


@router.post("/{collection_id}/reorder")
async def reorder_collection_item(
    collection_id: UUID,
    data: CollectionReorderDTO,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    collection = await require_collection_access(collection_id, user.id, db, write=True)
    await ensure_resource_unlocked("collection", collection_id, user.id, db)
    await db.execute(select(Collection.id).where(Collection.id == collection_id).with_for_update())

    if data.item_type == "folder":
        item = await db.get(Folder, data.item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Folder not found")
        source_parent_id = item.parent_id
        item_collection_id = await get_collection_id_for_folder(item.id, db)
        if item_collection_id != collection_id:
            raise HTTPException(status_code=404, detail="Folder not found")

        if data.target_parent_id is not None:
            target_collection_id = await get_collection_id_for_folder(data.target_parent_id, db)
            if target_collection_id != collection_id:
                raise HTTPException(status_code=400, detail="Target folder must belong to this collection")
            descendants = await _get_descendant_folder_ids(item.id, db)
            if data.target_parent_id in descendants:
                raise HTTPException(status_code=400, detail="A folder cannot be moved into itself or a descendant")
    else:
        if data.target_parent_id is None:
            raise HTTPException(status_code=400, detail="Requests must remain inside a folder")
        item = await db.get(Request, data.item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Request not found")
        source_parent_id = item.folder_id
        item_collection_id = await get_collection_id_for_folder(item.folder_id, db)
        if item_collection_id != collection_id:
            raise HTTPException(status_code=404, detail="Request not found")
        target_collection_id = await get_collection_id_for_folder(data.target_parent_id, db)
        if target_collection_id != collection_id:
            raise HTTPException(status_code=400, detail="Target folder must belong to this collection")

    folder_ids_to_lock = {folder_id for folder_id in (source_parent_id, data.target_parent_id) if folder_id is not None}
    if data.item_type == "folder":
        folder_ids_to_lock.add(item.id)
    for folder_id in sorted(folder_ids_to_lock, key=str):
        await ensure_resource_unlocked("folder", folder_id, user.id, db)
    if data.item_type == "request":
        await ensure_resource_unlocked("request", item.id, user.id, db)

    source_items = await _get_ordered_siblings(collection_id, source_parent_id, db)
    if item not in source_items:
        raise HTTPException(status_code=404, detail="Item not found in its source folder")

    source_index = source_items.index(item)
    target_parent_id = data.target_parent_id
    same_parent = source_parent_id == target_parent_id
    if same_parent:
        target_items = source_items
        target_items.pop(source_index)
        target_index = data.target_index - 1 if source_index < data.target_index else data.target_index
    else:
        target_items = await _get_ordered_siblings(collection_id, target_parent_id, db)
        source_items.pop(source_index)
        target_index = data.target_index

    target_index = min(max(target_index, 0), len(target_items))
    target_items.insert(target_index, item)

    now = datetime.now()
    if data.item_type == "folder":
        item.parent_id = target_parent_id
        item.collection_id = collection.id if target_parent_id is None else None
    else:
        item.folder_id = target_parent_id

    if not same_parent:
        for index, sibling in enumerate(source_items):
            sibling.sort_order = index
            sibling.updated_at = now
    for index, sibling in enumerate(target_items):
        sibling.sort_order = index
        sibling.updated_at = now

    await db.commit()
    return {"message": "Collection item reordered"}
