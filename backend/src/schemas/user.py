from pydantic import BaseModel, ConfigDict, Field

from schemas.base_schema import BaseSchema


class UserDTO(BaseSchema):
    model_config = ConfigDict(extra="ignore")
    email: str
    name: str


class UserLanguageUpdateDTO(BaseModel):
    language: str = Field(pattern=r"^[a-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$")
