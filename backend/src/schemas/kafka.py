from typing import Optional
from uuid import UUID

from pydantic import BaseModel


class KafkaExecutionDTO(BaseModel):
    id: UUID
    environment_id: Optional[UUID] = None