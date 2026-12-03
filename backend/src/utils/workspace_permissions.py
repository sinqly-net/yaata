from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection import Collection
from models.folder import Folder
from models.workspace import Workspace
from models.workspace_access import WorkspaceAccess
from schemas.workspace_access import WorkspaceAccessRights


async def get_collection_id_for_folder(folder_id: UUID, db: AsyncSession) -> UUID:
    current_folder_id = folder_id
    visited_folder_ids = set()

    while current_folder_id:
        if current_folder_id in visited_folder_ids:
            raise HTTPException(status_code=400, detail="Invalid folder hierarchy")
        visited_folder_ids.add(current_folder_id)

        folder = await db.get(Folder, current_folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="Folder not found")
        if folder.collection_id and folder.parent_id:
            raise HTTPException(status_code=400, detail="Invalid folder hierarchy")
        if folder.collection_id:
            return folder.collection_id
        if not folder.parent_id:
            raise HTTPException(status_code=400, detail="Folder is not attached to a collection")

        current_folder_id = folder.parent_id

    raise HTTPException(status_code=400, detail="Folder is not attached to a collection")


async def require_workspace_access(
    workspace_id: UUID,
    user_id: UUID,
    db: AsyncSession,
    write: bool = False,
) -> None:
    workspace = await db.get(Workspace, workspace_id)
    if not workspace:
        raise HTTPException(status_code=404, detail="Workspace not found")
    if workspace.created_by == user_id:
        return

    result = await db.execute(
        select(WorkspaceAccess).where(
            WorkspaceAccess.workspace_id == workspace_id,
            WorkspaceAccess.user_id == user_id,
        )
    )
    access = result.scalar_one_or_none()
    allowed_permissions = (
        {WorkspaceAccessRights.WRITE.value, WorkspaceAccessRights.ADMIN.value}
        if write
        else {
            WorkspaceAccessRights.READ.value,
            WorkspaceAccessRights.WRITE.value,
            WorkspaceAccessRights.ADMIN.value,
        }
    )
    if not access or access.permissions not in allowed_permissions:
        raise HTTPException(status_code=403, detail="Not authorized to access this workspace")


async def require_collection_access(
    collection_id: UUID,
    user_id: UUID,
    db: AsyncSession,
    write: bool = False,
) -> Collection:
    collection = await db.get(Collection, collection_id)
    if not collection:
        raise HTTPException(status_code=404, detail="Collection not found")

    await require_workspace_access(collection.workspace_id, user_id, db, write)
    return collection


async def require_folder_access(
    folder_id: UUID,
    user_id: UUID,
    db: AsyncSession,
    write: bool = False,
) -> None:
    collection_id = await get_collection_id_for_folder(folder_id, db)
    await require_collection_access(collection_id, user_id, db, write)