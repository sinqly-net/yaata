from typing import Optional
from uuid import UUID

from pydantic import BaseModel


class MqttExecutionDTO(BaseModel):
    id: UUID
    environment_id: Optional[UUID] = None
