import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection import Collection
from models.db import get_db
from models.user import User
from schemas.collection import CollectionCreateDTO, CollectionDTO
from utils.current_user import get_current_user
from utils.workspace_permissions import require_workspace_access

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
