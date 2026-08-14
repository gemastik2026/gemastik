from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DocumentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_key: str = Field(min_length=1, max_length=80)
    filename: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(min_length=1, max_length=127)
    size_bytes: int = Field(ge=1, le=10_485_760)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: dict[str, Any] = Field(default_factory=dict)
    documents: list[DocumentInput] = Field(default_factory=list, max_length=12)


class StatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticket_number: str = Field(min_length=1, max_length=40)
    verification_code: str = Field(min_length=1, max_length=80)


class OfficerDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["under_review", "approved", "rejected"]
    reason: str = Field(min_length=3, max_length=1000)
