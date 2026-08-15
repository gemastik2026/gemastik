"""Authenticated idempotent integration API for external government systems."""

from __future__ import annotations

import hashlib
import json
import secrets
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import func
from sqlmodel import Session, select

from app.core.uploads import (
    KTP_POLICY,
    OBJECTION_KTP_POLICY,
    OBJECTION_SUPPORTING_POLICY,
    TOR_POLICY,
    ValidatedUpload,
    validate_upload,
)
from app.db.database import get_db
from app.integration.auth import verify_integration_token
from app.integration.rate_limit import RateLimiter
from app.models.integration import IntegrationIdempotency, compute_request_hash
from app.models.keberatan import KeberatanInformasi
from app.models.permohonan import PermohonanInformasi
from app.schemas.portal import PublicStatusRead
from app.services.information_requests import (
    CreateInformationRequestCommand,
    InformationRequestDraft,
    InformationRequestService,
    StatusIdentifier,
    ValidationResult,
)
from app.services.objections import (
    CreateObjectionCommand,
    ObjectionAlreadyExistsError,
    ObjectionDraft,
    ObjectionNotFoundError,
    ObjectionService,
    ObjectionValidationResult,
)
from app.services.reporting import ReportingService

router = APIRouter(prefix="/integration/v1", tags=["integration"])

rate_limit = RateLimiter(rate_per_minute=60, burst=10)


class IntegrationLookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket_number: str | None = Field(default=None, min_length=1, max_length=50)
    nik: str | None = Field(default=None, pattern=r"^\d{16}$")
    page: int | None = Field(default=None, ge=1)
    page_size: int | None = Field(default=None, ge=1, le=10)

    @model_validator(mode="after")
    def validate_identifier_and_pagination(self) -> "IntegrationLookupRequest":
        if bool(self.ticket_number) == bool(self.nik):
            raise ValueError("Provide exactly one of ticket_number or nik")
        if self.ticket_number and (self.page is not None or self.page_size is not None):
            raise ValueError("Pagination is only supported for NIK lookups")
        return self


class IntegrationReconcileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    idempotency_key: str


class IntegrationCreateResponse(BaseModel):
    status: Literal["submitted", "duplicate"]
    ticket_number: str


class IntegrationEmptyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class IntegrationStatusRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_type: Literal["information_request", "objection"]
    ticket_number: str
    parent_ticket_number: str | None
    rincian_informasi: str
    objection_type: str | None
    objection_reason: str | None
    status: str
    created_at: datetime
    processed_at: datetime | None
    admin_response: str | None
    rejection_reason: str | None


class IntegrationStatusPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[IntegrationStatusRead]
    page: int = Field(ge=1)
    page_size: int = Field(ge=1, le=10)
    total_items: int = Field(ge=0)
    total_pages: int = Field(ge=0)


class IntegrationPublicInformationSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    search: str | None = Field(default=None, max_length=500)
    decision: Literal["all", "approved", "rejected"] = "all"
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=10, ge=1, le=50)
    year: str | None = Field(default=None, max_length=4)


class IntegrationPublicInformationItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticket_number: str
    rincian_informasi: str
    status: Literal["approved", "rejected"]
    created_at: datetime
    processed_at: datetime


class IntegrationPublicInformationSearchResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[IntegrationPublicInformationItem]
    total: int
    page: int
    page_size: int
    years: list[int]


class IntegrationRequestStatistics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    pending: int
    approved: int
    rejected: int


class IntegrationObjectionStatistics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: int
    pending: int
    responded: int


class IntegrationStatisticsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    information_requests: IntegrationRequestStatistics
    objections: IntegrationObjectionStatistics


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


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


def _request_hash_payload(
    draft: BaseModel,
    attachments: tuple[tuple[str, ValidatedUpload | None], ...],
) -> dict[str, object]:
    payload: dict[str, object] = draft.model_dump()
    for field_key, upload in attachments:
        if upload is None:
            continue
        payload[f"_{field_key}"] = {
            "filename": upload.original_name,
            "mime_type": upload.mime_type,
            "sha256": hashlib.sha256(upload.content).hexdigest(),
        }
    return payload


def _project_information_status(
    status_read: PublicStatusRead,
) -> IntegrationStatusRead:
    return IntegrationStatusRead(
        record_type="information_request",
        ticket_number=status_read.ticket_number,
        parent_ticket_number=None,
        rincian_informasi=status_read.rincian_informasi,
        objection_type=None,
        objection_reason=None,
        status=status_read.status,
        created_at=_as_utc(status_read.created_at),
        processed_at=_as_utc(status_read.processed_at),
        admin_response=status_read.admin_response,
        rejection_reason=status_read.rejection_reason,
    )


def _project_objection_status(
    session: Session,
    objection: KeberatanInformasi,
) -> IntegrationStatusRead:
    request = session.get(PermohonanInformasi, objection.permohonan_id)
    if request is None:
        raise HTTPException(
            status_code=500,
            detail="Objection record missing information request",
        )
    return IntegrationStatusRead(
        record_type="objection",
        ticket_number=objection.ticket_number,
        parent_ticket_number=objection.nomor_permohonan,
        rincian_informasi=request.rincian_informasi,
        objection_type=objection.jenis_keberatan,
        objection_reason=objection.alasan_keberatan,
        status=objection.status,
        created_at=_as_utc(objection.created_at),
        processed_at=_as_utc(objection.processed_at),
        admin_response=objection.admin_response,
        rejection_reason=None,
    )


@router.post(
    "/information-requests/validate",
    response_model=ValidationResult,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def validate_draft(draft: InformationRequestDraft) -> ValidationResult:
    return InformationRequestService.validate(draft)


@router.post(
    "/objections/validate",
    response_model=ObjectionValidationResult,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def validate_objection(
    draft: ObjectionDraft,
    session: Annotated[Session, Depends(get_db)],
) -> ObjectionValidationResult:
    return ObjectionService.validate(session, draft)


@router.post(
    "/information-requests/lookup",
    response_model=IntegrationStatusPage,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def lookup_request(
    payload: IntegrationLookupRequest,
    session: Annotated[Session, Depends(get_db)],
) -> IntegrationStatusPage:
    ticket = payload.ticket_number.strip().upper() if payload.ticket_number else None
    nik = payload.nik.strip() if payload.nik else None

    if ticket:
        request = session.exec(
            select(PermohonanInformasi).where(
                PermohonanInformasi.ticket_number == ticket,
            )
        ).first()
        if request is not None:
            identifier = StatusIdentifier(
                ticket_number=ticket,
                nik=request.nik,
            )
            items = [
                _project_information_status(item)
                for item in InformationRequestService.lookup(session, identifier)
            ]
            return IntegrationStatusPage(
                items=items,
                page=1,
                page_size=1,
                total_items=len(items),
                total_pages=1 if items else 0,
            )

        objection = session.exec(
            select(KeberatanInformasi).where(
                KeberatanInformasi.ticket_number == ticket,
            )
        ).first()
        if objection is None:
            return IntegrationStatusPage(
                items=[],
                page=1,
                page_size=1,
                total_items=0,
                total_pages=0,
            )
        item = _project_objection_status(session, objection)
        return IntegrationStatusPage(
            items=[item],
            page=1,
            page_size=1,
            total_items=1,
            total_pages=1,
        )

    page = payload.page or 1
    page_size = payload.page_size or 5
    total = session.exec(
        select(func.count(PermohonanInformasi.id)).where(
            PermohonanInformasi.nik == nik,
        )
    ).one()
    items = [
        _project_information_status(item)
        for item in InformationRequestService.lookup(
            session,
            StatusIdentifier(nik=nik),
            page=page,
            page_size=page_size,
        )
    ]
    return IntegrationStatusPage(
        items=items,
        page=page,
        page_size=page_size,
        total_items=total,
        total_pages=(total + page_size - 1) // page_size if total else 0,
    )


@router.post(
    "/information-requests",
    response_model=IntegrationCreateResponse,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
async def create_request(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str, Depends(_require_idempotency_key)],
) -> IntegrationCreateResponse:
    content_type = request.headers.get("content-type", "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        draft_str = form.get("draft")
        if not draft_str or not isinstance(draft_str, str):
            raise HTTPException(status_code=422, detail="Draft field required for multipart")
        try:
            draft_dict = json.loads(draft_str)
        except (json.JSONDecodeError, TypeError):
            raise HTTPException(status_code=422, detail="Draft must be valid JSON")

        ktp_entry = form.get("ktp")
        if not ktp_entry or not hasattr(ktp_entry, "read"):
            raise HTTPException(status_code=422, detail="KTP file is required")

        draft = InformationRequestDraft.model_validate(draft_dict)
        ktp_upload = await validate_upload(ktp_entry, KTP_POLICY, "KTP")

        tor_upload = None
        tor_entry = form.get("tor")
        if tor_entry and hasattr(tor_entry, "read") and tor_entry.filename:
            tor_upload = await validate_upload(tor_entry, TOR_POLICY, "TOR")
    else:
        body_bytes = await request.body()
        try:
            draft_dict = json.loads(body_bytes) if body_bytes else {}
        except (json.JSONDecodeError, TypeError):
            raise HTTPException(status_code=422, detail="Invalid JSON body")
        draft = InformationRequestDraft.model_validate(draft_dict)
        ktp_upload = None
        tor_upload = None

    validation = InformationRequestService.validate(draft)
    if not validation.valid:
        raise HTTPException(status_code=422, detail=validation.model_dump())

    request_hash = compute_request_hash(
        _request_hash_payload(
            draft,
            (("ktp", ktp_upload), ("tor", tor_upload)),
        )
    )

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
        ktp_upload=ktp_upload,
        tor_upload=tor_upload,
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
    "/objections",
    response_model=IntegrationCreateResponse,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
async def create_objection(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str, Depends(_require_idempotency_key)],
) -> IntegrationCreateResponse:
    content_type = request.headers.get("content-type", "").lower()
    ktp_upload = None
    supporting_upload = None

    if "multipart/form-data" in content_type:
        form = await request.form()
        draft_str = form.get("draft")
        if not draft_str or not isinstance(draft_str, str):
            raise HTTPException(status_code=422, detail="Draft field required for multipart")
        try:
            draft_dict = json.loads(draft_str)
        except (json.JSONDecodeError, TypeError):
            raise HTTPException(status_code=422, detail="Draft must be valid JSON")
        try:
            draft = ObjectionDraft.model_validate(draft_dict)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc.errors())) from exc

        ktp_entry = form.get("ktp")
        supporting_entry = form.get("dokumen_pendukung")
        legacy_supporting_entry = form.get("file_pendukung")
        if supporting_entry is not None and legacy_supporting_entry is not None:
            raise HTTPException(
                status_code=422,
                detail="Gunakan salah satu field dokumen_pendukung atau file_pendukung",
            )
        supporting_entry = supporting_entry or legacy_supporting_entry

        if ktp_entry is not None and not hasattr(ktp_entry, "read"):
            raise HTTPException(status_code=422, detail="Field KTP harus berupa berkas")
        if supporting_entry is not None and not hasattr(supporting_entry, "read"):
            raise HTTPException(
                status_code=422,
                detail="Field dokumen_pendukung harus berupa berkas",
            )
        ktp_upload = (
            await validate_upload(ktp_entry, OBJECTION_KTP_POLICY, "KTP")
            if ktp_entry is not None and getattr(ktp_entry, "filename", None)
            else None
        )
        supporting_upload = (
            await validate_upload(
                supporting_entry,
                OBJECTION_SUPPORTING_POLICY,
                "dokumen pendukung",
            )
            if supporting_entry is not None and getattr(supporting_entry, "filename", None)
            else None
        )
    else:
        body_bytes = await request.body()
        try:
            draft_dict = json.loads(body_bytes) if body_bytes else {}
            draft = ObjectionDraft.model_validate(draft_dict)
        except (json.JSONDecodeError, TypeError, ValidationError) as exc:
            raise HTTPException(status_code=422, detail="Invalid objection draft") from exc

    request_hash = compute_request_hash(
        _request_hash_payload(
            draft,
            (("ktp", ktp_upload), ("dokumen_pendukung", supporting_upload)),
        )
    )
    existing = session.exec(
        select(IntegrationIdempotency).where(
            IntegrationIdempotency.operation == "create_objection",
            IntegrationIdempotency.idempotency_key == idempotency_key,
        )
    ).first()

    if existing:
        if not secrets.compare_digest(existing.request_sha256, request_hash):
            raise HTTPException(status_code=409, detail="IDEMPOTENCY_CONFLICT")
        if existing.permohonan_id:
            objection = session.exec(
                select(KeberatanInformasi).where(
                    KeberatanInformasi.permohonan_id == existing.permohonan_id
                )
            ).first()
            if objection:
                response.status_code = status.HTTP_200_OK
                return IntegrationCreateResponse(
                    status="duplicate",
                    ticket_number=objection.ticket_number,
                )
        raise HTTPException(
            status_code=500,
            detail="Duplicate idempotency record missing objection",
        )

    validation = ObjectionService.validate(session, draft)
    if not validation.valid:
        if any("tidak ditemukan" in issue.lower() for issue in validation.issues):
            raise HTTPException(status_code=404, detail=validation.issues[0])
        if any("sudah terdaftar" in issue.lower() for issue in validation.issues):
            raise HTTPException(status_code=409, detail=validation.issues[0])
        raise HTTPException(status_code=422, detail=validation.model_dump())

    try:
        result = ObjectionService.create(
            session,
            CreateObjectionCommand(
                draft=draft,
                ktp_upload=ktp_upload,
                supporting_upload=supporting_upload,
            ),
        )
    except ObjectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ObjectionAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    ledger = IntegrationIdempotency(
        operation="create_objection",
        idempotency_key=idempotency_key,
        request_sha256=request_hash,
        permohonan_id=result.permohonan_id,
    )
    session.add(ledger)
    session.commit()

    response.status_code = status.HTTP_201_CREATED
    return IntegrationCreateResponse(
        status="submitted",
        ticket_number=result.ticket_number,
    )


@router.post(
    "/public-information/search",
    response_model=IntegrationPublicInformationSearchResponse,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def search_public_information(
    payload: IntegrationPublicInformationSearchRequest,
    session: Annotated[Session, Depends(get_db)],
) -> IntegrationPublicInformationSearchResponse:
    try:
        result = ReportingService.public_archive(
            session,
            page=payload.page,
            page_size=payload.page_size,
            search=payload.search,
            decision=payload.decision,
            year=payload.year,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return IntegrationPublicInformationSearchResponse(
        items=[
            IntegrationPublicInformationItem.model_validate(
                item,
                from_attributes=True,
            )
            for item in result.items
        ],
        total=result.total,
        page=result.page,
        page_size=result.page_size,
        years=result.years,
    )


@router.post(
    "/statistics",
    response_model=IntegrationStatisticsResponse,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def service_statistics(
    _payload: IntegrationEmptyInput,
    session: Annotated[Session, Depends(get_db)],
) -> IntegrationStatisticsResponse:
    summary = ReportingService.dashboard_summary(session)
    return IntegrationStatisticsResponse(
        information_requests=IntegrationRequestStatistics(
            total=summary.total,
            pending=summary.pending,
            approved=summary.approved,
            rejected=summary.rejected,
        ),
        objections=IntegrationObjectionStatistics(
            total=summary.objections_total,
            pending=summary.objections_pending,
            responded=summary.objections_responded,
        ),
    )


@router.post(
    "/information-requests/reconcile",
    response_model=IntegrationStatusRead,
    dependencies=[Depends(verify_integration_token), Depends(rate_limit)],
)
def reconcile_request(
    payload: IntegrationReconcileRequest,
    session: Annotated[Session, Depends(get_db)],
) -> IntegrationStatusRead:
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

    return _project_information_status(
        InformationRequestService.lookup(
            session,
            StatusIdentifier(
                ticket_number=permohonan.ticket_number,
                nik=permohonan.nik,
            ),
        )[0]
    )
