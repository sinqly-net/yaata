from typing import Any, List, Optional
from uuid import UUID

from pydantic import ConfigDict, BaseModel, Field

from schemas.base_schema import BaseSchema
from schemas.request import RequestDTO


class FolderCreateDTO(BaseModel):
    name: str
    collection_id: Optional[UUID] = None
    parent_id: Optional[UUID] = None


class FolderUpdateDTO(BaseModel):
    name: str


class OpenApiLinkDTO(BaseModel):
    url: str


class OpenApiOperationDTO(BaseModel):
    method: str
    path: str
    tags: List[str] = Field(default_factory=list)
    name: str
    url: str
    headers: Optional[List[dict[str, Any]]] = None
    query_params: Optional[List[dict[str, Any]]] = None
    body: Optional[Any] = None


class OpenApiSyncDTO(BaseModel):
    operations: List[OpenApiOperationDTO]


class FolderDTO(BaseSchema):
    model_config = ConfigDict(extra="ignore")
    name: str
    sort_order: Optional[int] = None
    collection_id: Optional[UUID] = None
    parent_id: Optional[UUID] = None
    openapi_url: Optional[str] = None
    openapi_source_url: Optional[str] = None
    openapi_tag: Optional[str] = None
    folders: List['FolderDTO'] = []
    requests: List[RequestDTO] = []
