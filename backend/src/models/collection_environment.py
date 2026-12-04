from sqlalchemy import Column, ForeignKey, String, UniqueConstraint, UUID
from sqlalchemy.dialects.postgresql import JSONB

from .db import BaseTableEntity


class CollectionEnvironment(BaseTableEntity):
    __tablename__ = "collection_environment"
    __table_args__ = (UniqueConstraint("collection_id", "user_id", "name"),)

    collection_id = Column(UUID, ForeignKey("collection.id", ondelete="CASCADE"), nullable=False)
    user_id = Column(UUID, ForeignKey('"user".id', ondelete="CASCADE"), nullable=False)
    name = Column(String, nullable=False)
    variables = Column(JSONB, nullable=False, default=dict)