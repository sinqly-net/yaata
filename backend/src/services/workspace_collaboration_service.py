import uuid
import hashlib
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection import Collection
from models.folder import Folder
from models.request import Request
from models.user import User
from models.workspace_edit_lock import WorkspaceEditLock
from utils.workspace_permissions import (
    get_collection_id_for_folder,
    require_workspace_access,
)

ResourceType = Literal["request", "folder", "collection"]
LOCK_TTL = timedelta(seconds=45)


def _advisory_lock_key(resource_type: ResourceType, resource_id: UUID) -> int:
    digest = hashlib.sha256(f"{resource_type}:{resource_id}".encode()).digest()[:8]
    return int.from_bytes(digest, byteorder="big", signed=True)


async def resource_workspace_id(
    resource_type: ResourceType,
    resource_id: UUID,
    user_id: UUID,
    db: AsyncSession,
    *,
    write: bool,
) -> UUID:
    if resource_type == "collection":
        resource = await db.get(Collection, resource_id)
        if not resource:
            raise HTTPException(status_code=404, detail="Collection not found")
        workspace_id = resource.workspace_id
    elif resource_type == "folder":
        resource = await db.get(Folder, resource_id)
        if not resource:
            raise HTTPException(status_code=404, detail="Folder not found")
        collection_id = await get_collection_id_for_folder(resource.id, db)
        collection = await db.get(Collection, collection_id)
        if not collection:
            raise HTTPException(status_code=404, detail="Collection not found")
        workspace_id = collection.workspace_id
    else:
        resource = await db.get(Request, resource_id)
        if not resource:
            raise HTTPException(status_code=404, detail="Request not found")
        collection_id = await get_collection_id_for_folder(resource.folder_id, db)
        collection = await db.get(Collection, collection_id)
        if not collection:
            raise HTTPException(status_code=404, detail="Collection not found")
        workspace_id = collection.workspace_id

    await require_workspace_access(workspace_id, user_id, db, write=write)
    return workspace_id


async def acquire_lock(
    workspace_id: UUID,
    resource_type: ResourceType,
    resource_id: UUID,
    user_id: UUID,
    connection_id: UUID,
    db: AsyncSession,
) -> bool:
    now = datetime.now()
    lock_id = uuid.uuid4()
    await db.execute(
        select(
            func.pg_advisory_xact_lock(_advisory_lock_key(resource_type, resource_id))
        )
    )
    statement = insert(WorkspaceEditLock).values(
        id=lock_id,
        workspace_id=workspace_id,
        resource_type=resource_type,
        resource_id=resource_id,
        user_id=user_id,
        connection_id=connection_id,
        expires_at=now + LOCK_TTL,
        created_at=now,
        updated_at=now,
    )
    statement = statement.on_conflict_do_update(
        index_elements=[WorkspaceEditLock.resource_type, WorkspaceEditLock.resource_id],
        set_={
            "workspace_id": workspace_id,
            "user_id": user_id,
            "connection_id": connection_id,
            "expires_at": now + LOCK_TTL,
            "updated_at": now,
        },
        where=or_(
            WorkspaceEditLock.expires_at <= now, WorkspaceEditLock.user_id == user_id
        ),
    ).returning(WorkspaceEditLock.id)
    result = await db.execute(statement)
    acquired = result.scalar_one_or_none() is not None
    await db.commit()
    return acquired


async def release_lock(
    workspace_id: UUID,
    resource_type: ResourceType,
    resource_id: UUID,
    user_id: UUID,
    db: AsyncSession,
) -> None:
    await db.execute(
        select(
            func.pg_advisory_xact_lock(_advisory_lock_key(resource_type, resource_id))
        )
    )
    await db.execute(
        delete(WorkspaceEditLock).where(
            WorkspaceEditLock.workspace_id == workspace_id,
            WorkspaceEditLock.resource_type == resource_type,
            WorkspaceEditLock.resource_id == resource_id,
            WorkspaceEditLock.user_id == user_id,
        )
    )
    await db.commit()


async def release_connection_locks(connection_id: UUID, db: AsyncSession) -> None:
    result = await db.execute(
        select(WorkspaceEditLock.resource_type, WorkspaceEditLock.resource_id)
        .where(WorkspaceEditLock.connection_id == connection_id)
        .order_by(WorkspaceEditLock.resource_type, WorkspaceEditLock.resource_id)
    )
    for resource_type, resource_id in result.all():
        await db.execute(
            select(
                func.pg_advisory_xact_lock(
                    _advisory_lock_key(resource_type, resource_id)
                )
            )
        )
    await db.execute(
        delete(WorkspaceEditLock).where(
            WorkspaceEditLock.connection_id == connection_id
        )
    )
    await db.commit()


async def refresh_connection_locks(connection_id: UUID, db: AsyncSession) -> None:
    now = datetime.now()
    await db.execute(
        update(WorkspaceEditLock)
        .where(
            WorkspaceEditLock.connection_id == connection_id,
            WorkspaceEditLock.expires_at > now,
        )
        .values(expires_at=now + LOCK_TTL, updated_at=now)
    )
    await db.commit()


async def ensure_resource_unlocked(
    resource_type: ResourceType,
    resource_id: UUID,
    user_id: UUID,
    db: AsyncSession,
) -> None:
    now = datetime.now()
    await db.execute(
        select(
            func.pg_advisory_xact_lock(_advisory_lock_key(resource_type, resource_id))
        )
    )
    result = await db.execute(
        select(WorkspaceEditLock, User.name)
        .join(User, User.id == WorkspaceEditLock.user_id)
        .where(
            WorkspaceEditLock.resource_type == resource_type,
            WorkspaceEditLock.resource_id == resource_id,
            WorkspaceEditLock.expires_at > now,
        )
    )
    row = result.first()
    if row and row[0].user_id != user_id:
        raise HTTPException(
            status_code=423,
            detail={
                "code": "resource_locked",
                "resource_type": resource_type,
                "owner": row[1],
            },
        )


async def get_workspace_state(
    workspace_id: UUID,
    user_id: UUID,
    db: AsyncSession,
) -> dict:
    now = datetime.now()
    await db.execute(
        delete(WorkspaceEditLock).where(
            WorkspaceEditLock.workspace_id == workspace_id,
            WorkspaceEditLock.expires_at <= now,
        )
    )
    revision_result = await db.execute(
        text(
            "SELECT revision FROM workspace_revision WHERE workspace_id = :workspace_id"
        ),
        {"workspace_id": workspace_id},
    )
    revision = revision_result.scalar_one_or_none() or 0
    lock_result = await db.execute(
        select(WorkspaceEditLock, User.name)
        .join(User, User.id == WorkspaceEditLock.user_id)
        .where(
            WorkspaceEditLock.workspace_id == workspace_id,
            WorkspaceEditLock.expires_at > now,
        )
        .order_by(WorkspaceEditLock.resource_type, WorkspaceEditLock.resource_id)
    )
    locks = [
        {
            "resourceType": lock.resource_type,
            "resourceId": str(lock.resource_id),
            "userId": str(lock.user_id),
            "userName": user_name,
            "mine": lock.user_id == user_id,
            "expiresAt": lock.expires_at.isoformat(),
        }
        for lock, user_name in lock_result.all()
    ]
    await db.commit()
    return {"revision": int(revision), "locks": locks}


async def get_user_for_session(session_id: str, db: AsyncSession) -> User | None:
    from models.session import Session as DBSession

    session = await db.get(DBSession, session_id)
    if not session or session.expires_at < datetime.now():
        return None
    user = await db.get(User, session.user_id)
    return user
