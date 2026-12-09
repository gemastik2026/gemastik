from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class DocumentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_key: str = Field(min_length=1, max_length=80)
    filename: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(min_length=1, max_length=127)
    size_bytes: int = Field(ge=1, le=10_485_760)
    data: str | None = Field(default=None, max_length=14_000_000)
    sha256: str | None = Field(
        default=None, min_length=64, max_length=64, pattern=r"^[0-9a-fA-F]{64}$"
    )


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: dict[str, Any] = Field(default_factory=dict)
    documents: list[DocumentInput] = Field(default_factory=list, max_length=12)


class StatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticket_number: str | None = Field(default=None, min_length=1, max_length=40)
    nik: str | None = Field(default=None, pattern=r"^\d{16}$")
    page: int | None = Field(default=None, ge=1)
    page_size: int | None = Field(default=None, ge=1, le=10)

    @model_validator(mode="after")
    def validate_identifier_and_pagination(self) -> "StatusRequest":
        if bool(self.ticket_number) == bool(self.nik):
            raise ValueError("Provide exactly one of ticket_number or nik")
        if self.ticket_number and (self.page is not None or self.page_size is not None):
            raise ValueError("Pagination is only supported for NIK lookups")
        return self


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=72)


class AdminRead(BaseModel):
    id: str
    username: str


class AdminDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["under_review", "approved", "rejected"]
    reason: str = Field(min_length=3, max_length=1000)


class AdminApplicationListItem(BaseModel):
    ticket_number: str
    service_code: str
    applicant: str
    status: str
    created_at: datetime
    updated_at: datetime


class AdminApplicationPage(BaseModel):
    items: list[AdminApplicationListItem]
    total: int
    page: int
    page_size: int
