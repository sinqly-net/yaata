from sqlalchemy import Column, ForeignKey, Index, JSON, String, Text, UUID

from .db import BaseTableEntity


class KeyValueStoreInstance(BaseTableEntity):
    __tablename__ = "key_value_store_instance"
    __table_args__ = (
        Index("ix_kv_instance_owner_workspace", "owner_id", "workspace_id"),
    )

    owner_id = Column(UUID, ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    workspace_id = Column(
        UUID, ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False
    )
    provider_id = Column(String(64), nullable=False)
    display_name = Column(String(128), nullable=False)
    store_kind = Column(String(16), nullable=False)
    template_id = Column(String(128), nullable=True)
    settings = Column(JSON, nullable=False)
    encrypted_credential = Column(Text, nullable=True)
    permissions = Column(JSON, nullable=False)
    paths = Column(JSON, nullable=False)


class KeyValueStorePathSelection(BaseTableEntity):
    __tablename__ = "key_value_store_path_selection"
    __table_args__ = (
        Index(
            "uq_kv_path_selection_instance_user", "instance_id", "user_id", unique=True
        ),
    )

    instance_id = Column(
        UUID,
        ForeignKey("key_value_store_instance.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id = Column(UUID, ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    selected_path_id = Column(UUID, nullable=False)
