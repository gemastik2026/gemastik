from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone

from sqlmodel import Field, SQLModel


class IntegrationIdempotency(SQLModel, table=True):
    __tablename__ = "integration_idempotency"
    __table_args__ = {"extend_existing": True}

    id: int = Field(default=None, primary_key=True)
    operation: str = Field(max_length=50, index=True)
    idempotency_key: str = Field(max_length=36)
    request_sha256: str = Field(max_length=64)
    permohonan_id: int | None = Field(default=None, foreign_key="permohonan_informasi.id")
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


def compute_request_hash(data: dict) -> str:
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
