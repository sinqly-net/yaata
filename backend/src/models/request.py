from typing import List

from sqlalchemy import Column, String, JSON, UUID, ForeignKey, Integer
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from schemas.methode import HttpMethod
from .db import BaseTableEntity


class Request(BaseTableEntity):
    __tablename__ = "request"
    name = Column(String, nullable=False)
    url = Column(String, nullable=True)
    body = Column(JSON, nullable=True)
    kafka_config = Column(JSONB, nullable=True)
    mqtt_config = Column(JSONB, nullable=True)
    query_params = Column(JSON, nullable=True)
    headers = Column(JSON, nullable=True)
    method = Column(String, default=HttpMethod.GET.value, nullable=False)  # enum HttpMethod
    request_type = Column(String, default="http", nullable=False)
    sort_order = Column(Integer, nullable=True)
    openapi_key = Column(String, nullable=True)
    folder_id: Mapped[UUID] = mapped_column(ForeignKey("folder.id"))
    folder: Mapped["Folder"] = relationship(back_populates="requests", lazy="selectin")
    history: Mapped[List["RequestHistory"]] = relationship(back_populates="request", lazy="selectin")
