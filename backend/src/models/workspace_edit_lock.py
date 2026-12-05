from sqlalchemy import Column, ForeignKey, String, UUID, DateTime, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .db import BaseTableEntity


class WorkspaceEditLock(BaseTableEntity):
    __tablename__ = "workspace_edit_lock"
    __table_args__ = (UniqueConstraint("resource_type", "resource_id"),)

    workspace_id: Mapped[UUID] = mapped_column(
        ForeignKey("workspace.id", ondelete="CASCADE")
    )
    resource_type = Column(String(16), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(UUID, nullable=False)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("user.id", ondelete="CASCADE"))
    connection_id: Mapped[UUID] = mapped_column(UUID, nullable=False)
    expires_at = Column(DateTime, nullable=False)
