import re
from typing import Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from schemas.base_schema import BaseSchema
from schemas.folder import FolderDTO


class CollectionCreateDTO(BaseModel):
    name: str
    workspace_id: UUID


class CollectionReorderDTO(BaseModel):
    item_type: Literal["folder", "request"]
    item_id: UUID
    target_parent_id: Optional[UUID] = None
    target_index: int = Field(ge=0)


class CollectionEnvironmentDTO(BaseModel):
    id: UUID
    name: str = Field(min_length=1, max_length=100)
    variables: Dict[str, str] = Field(default_factory=dict, max_length=200)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Environment name cannot be empty")
        return value

    @field_validator("variables")
    @classmethod
    def validate_variable_keys(cls, value: Dict[str, str]) -> Dict[str, str]:
        for key in value:
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
                raise ValueError(f"Invalid environment variable name: {key}")
        return value


class CollectionEnvironmentsUpdateDTO(BaseModel):
    environments: List[CollectionEnvironmentDTO] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def validate_unique_environments(self):
        ids = [environment.id for environment in self.environments]
        names = [environment.name.casefold() for environment in self.environments]
        if len(ids) != len(set(ids)):
            raise ValueError("Environment IDs must be unique")
        if len(names) != len(set(names)):
            raise ValueError("Environment names must be unique")
        return self


class CollectionEnvironmentsDTO(BaseModel):
    environments: List[CollectionEnvironmentDTO] = Field(default_factory=list)


class CollectionDTO(BaseSchema):
    model_config = ConfigDict(extra="ignore")
    name: str
    folders: List[FolderDTO]
