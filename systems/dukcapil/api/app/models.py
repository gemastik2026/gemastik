from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

from sqlmodel import Field, SQLModel


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


class Application(SQLModel, table=True):
    __tablename__ = "dukcapil_applications"

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True)
    ticket_number: str = Field(index=True, unique=True, max_length=40)
    service_code: str = Field(index=True, max_length=80)
    nik: str | None = Field(default=None, index=True, max_length=16)
    status: str = Field(index=True, max_length=32, default="submitted")
    request_hash: str = Field(max_length=64)
    idempotency_key: str = Field(index=True, unique=True, max_length=100)
    payload_json: str
    documents_json: str
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)


class ApplicationEvent(SQLModel, table=True):
    __tablename__ = "dukcapil_application_events"

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True)
    application_id: str = Field(index=True, max_length=36)
    status: str = Field(max_length=32)
    reason: str = Field(default="", max_length=1000)
    actor_admin_id: str | None = Field(default=None, index=True, max_length=36)
    created_at: datetime = Field(default_factory=now_utc)


class AdminUser(SQLModel, table=True):
    __tablename__ = "dukcapil_admin_users"

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True, max_length=36)
    username: str = Field(index=True, unique=True, max_length=100)
    hashed_password: str = Field(max_length=255)
    is_active: bool = Field(default=True)
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)
