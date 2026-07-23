"""Authenticated idempotent integration API for external government systems."""

from __future__ import annotations

import secrets
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict
from sqlmodel import Session, select

from app.db.database import get_db
from app.integration.auth import verify_integration_token
from app.integration.rate_limit import RateLimiter
from app.models.integration import IntegrationIdempotency, compute_request_hash
from app.models.permohonan import PermohonanInformasi
from app.schemas.portal import PublicStatusRead
from app.services.information_requests import (
    CreateInformationRequestCommand,
    InformationRequestDraft,
    InformationRequestService,
    StatusIdentifier,
    ValidationResult,
)

router = APIRouter(prefix="/integration/v1", tags=["integration"])

rate_limit = RateLimiter(rate_per_minute=60, burst=10)


class IntegrationLookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket_number: str | None = None
    nik: str | None = None


class IntegrationReconcileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    idempotency_key: str


class IntegrationCreateResponse(BaseModel):
    status: Literal["submitted", "duplicate"]
    ticket_number: str


def _require_idempotency_key(request: Request) -> str:
    value = request.headers.get("Idempotency-Key", "").strip()
    if not value:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header is required",
        )
    if len(value) > 36:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key too long",
        )
    return value


@router.post(
    "/information-requests/validate",
    response_model=ValidationResult,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def validate_draft(draft: InformationRequestDraft) -> ValidationResult:
    return InformationRequestService.validate(draft)


@router.post(
    "/information-requests/lookup",
    response_model=list[PublicStatusRead],
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def lookup_request(
    payload: IntegrationLookupRequest,
    session: Annotated[Session, Depends(get_db)],
) -> list[PublicStatusRead]:
    ticket = payload.ticket_number.strip().upper() if payload.ticket_number else None
    nik = payload.nik.strip() if payload.nik else None

    if ticket and nik:
        pass
    elif ticket:
        permohonan = session.exec(
            select(PermohonanInformasi).where(
                PermohonanInformasi.ticket_number == ticket,
            )
        ).first()
        if permohonan is None:
            return []
        nik = permohonan.nik
    elif nik:
        pass
    else:
        raise HTTPException(
            status_code=422,
            detail="Provide exactly one of ticket_number or nik",
        )

    identifier = StatusIdentifier(
        ticket_number=ticket,
        nik=nik,
    )
    return InformationRequestService.lookup(session, identifier)


@router.post(
    "/information-requests",
    response_model=IntegrationCreateResponse,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def create_request(
    draft: InformationRequestDraft,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str, Depends(_require_idempotency_key)],
) -> IntegrationCreateResponse:
    draft_dict = draft.model_dump()
    request_hash = compute_request_hash(draft_dict)

    existing = session.exec(
        select(IntegrationIdempotency).where(
            IntegrationIdempotency.operation == "create",
            IntegrationIdempotency.idempotency_key == idempotency_key,
        )
    ).first()

    if existing:
        if not secrets.compare_digest(existing.request_sha256, request_hash):
            raise HTTPException(status_code=409, detail="IDEMPOTENCY_CONFLICT")
        if existing.permohonan_id:
            permohonan = session.get(PermohonanInformasi, existing.permohonan_id)
            if permohonan:
                response.status_code = status.HTTP_200_OK
                return IntegrationCreateResponse(
                    status="duplicate",
                    ticket_number=permohonan.ticket_number,
                )
        raise HTTPException(
            status_code=500,
            detail="Duplicate idempotency record missing permohonan",
        )

    command = CreateInformationRequestCommand(
        draft=draft,
        source="gov_agent",
        ktp_upload=None,
        tor_upload=None,
    )

    try:
        result = InformationRequestService.create(session, command)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    ledger = IntegrationIdempotency(
        operation="create",
        idempotency_key=idempotency_key,
        request_sha256=request_hash,
        permohonan_id=result.id,
    )
    session.add(ledger)
    session.commit()

    response.status_code = status.HTTP_201_CREATED
    return IntegrationCreateResponse(
        status="submitted",
        ticket_number=result.ticket_number,
    )


@router.post(
    "/information-requests/reconcile",
    response_model=PublicStatusRead,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def reconcile_request(
    payload: IntegrationReconcileRequest,
    session: Annotated[Session, Depends(get_db)],
) -> PublicStatusRead:
    ledger = session.exec(
        select(IntegrationIdempotency).where(
            IntegrationIdempotency.operation == "create",
            IntegrationIdempotency.idempotency_key == payload.idempotency_key,
        )
    ).first()

    if not ledger:
        raise HTTPException(status_code=404, detail="IDEMPOTENCY_NOT_FOUND")

    if not ledger.permohonan_id:
        raise HTTPException(
            status_code=500,
            detail="Reconcile record missing permohonan",
        )

    permohonan = session.get(PermohonanInformasi, ledger.permohonan_id)
    if not permohonan:
        raise HTTPException(status_code=404, detail="Permohonan not found")

    return InformationRequestService.lookup(
        session,
        StatusIdentifier(ticket_number=permohonan.ticket_number, nik=permohonan.nik),
    )[0]
