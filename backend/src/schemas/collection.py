from typing import List
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from schemas.base_schema import BaseSchema
from schemas.folder import FolderDTO


class CollectionCreateDTO(BaseModel):
    name: str
    workspace_id: UUID


class CollectionDTO(BaseSchema):
    model_config = ConfigDict(extra="ignore")
    name: str
    folders: List[FolderDTO]
