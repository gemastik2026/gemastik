"""Authenticated administration APIs for PPID requests and objections."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.api.deps import get_current_user, require_trusted_origin
from app.core.uploads import RESULT_POLICY, resolve_stored_file, save_upload, validate_upload
from app.db.database import get_db
from app.models.keberatan import BerkasKeberatan, KeberatanInformasi
from app.models.permohonan import BerkasDokumen, PermohonanInformasi
from app.models.user import User
from app.schemas.portal import (
    ActivityPoint,
    AdminObjectionDetail,
    AdminObjectionList,
    AdminObjectionSummary,
    AdminRequestDetail,
    AdminRequestList,
    AdminRequestSummary,
    DashboardSummary,
    RejectRequest,
    RespondObjection,
)
from app.services.information_requests import (
    ApproveCommand,
    InformationRequestService,
)

router = APIRouter(
    prefix="/admin",
    tags=["admin"],
    dependencies=[Depends(get_current_user), Depends(require_trusted_origin)],
)
JAKARTA_TZ = ZoneInfo("Asia/Jakarta")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _get_request_detail(session: Session, request_id: int, *, lock: bool = False) -> PermohonanInformasi:
    statement = (
        select(PermohonanInformasi)
        .where(PermohonanInformasi.id == request_id)
        .options(selectinload(PermohonanInformasi.berkas))
    )
    if lock:
        statement = statement.with_for_update()
    request = session.exec(statement).first()
    if not request:
        raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
    return request


def _ensure_pending(request: PermohonanInformasi) -> None:
    if request.status != "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Permohonan sudah diproses")


def _get_objection_detail(session: Session, objection_id: int, *, lock: bool = False) -> KeberatanInformasi:
    statement = (
        select(KeberatanInformasi)
        .where(KeberatanInformasi.id == objection_id)
        .options(selectinload(KeberatanInformasi.berkas))
    )
    if lock:
        statement = statement.with_for_update()
    objection = session.exec(statement).first()
    if not objection:
        raise HTTPException(status_code=404, detail="Keberatan tidak ditemukan")
    return objection


@router.get("/permohonan", response_model=AdminRequestList)
def list_requests(
    session: Annotated[Session, Depends(get_db)],
    status_filter: str = "pending",
    page: int = 1,
    page_size: int = 10,
    search: str | None = None,
    status: str | None = None,
) -> AdminRequestList:
    """List requests; ``status`` is canonical while ``status_filter`` is a compatibility alias."""
    selected_status = status if status is not None else status_filter
    if page < 1 or page_size < 1 or page_size > 100:
        raise HTTPException(status_code=422, detail="Parameter pagination tidak valid")
    allowed = {"pending", "approved", "rejected"}
    filters = []
    if selected_status != "all":
        statuses = {part.strip() for part in selected_status.split(",") if part.strip()}
        if not statuses or not statuses.issubset(allowed):
            raise HTTPException(status_code=422, detail="Status tidak valid")
        filters.append(PermohonanInformasi.status.in_(statuses))
    if search and (query := search.strip()):
        pattern = f"%{_escape_like(query.lower())}%"
        filters.append(
            or_(
                func.lower(PermohonanInformasi.ticket_number).like(pattern, escape="\\"),
                func.lower(PermohonanInformasi.nama_lengkap).like(pattern, escape="\\"),
                func.lower(PermohonanInformasi.rincian_informasi).like(pattern, escape="\\"),
            )
        )

    statement = select(PermohonanInformasi)
    count_statement = select(func.count(PermohonanInformasi.id))
    if filters:
        statement = statement.where(*filters)
        count_statement = count_statement.where(*filters)
    total = int(session.exec(count_statement).one())
    items = session.exec(
        statement.order_by(PermohonanInformasi.created_at.desc(), PermohonanInformasi.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return AdminRequestList(items=items, total=total, page=page, page_size=page_size)


@router.get("/permohonan/{request_id}", response_model=AdminRequestDetail)
def get_request(request_id: int, session: Annotated[Session, Depends(get_db)]) -> PermohonanInformasi:
    return _get_request_detail(session, request_id)


@router.post("/permohonan/{request_id}/approve", response_model=AdminRequestDetail)
async def approve_request(
    request_id: int,
    session: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
    admin_response: Annotated[str | None, Form()] = None,
    result: Annotated[UploadFile | None, File()] = None,
) -> PermohonanInformasi:
    response_text = admin_response.strip() if admin_response else None
    validated_result = await validate_upload(result, RESULT_POLICY, "hasil") if result and result.filename else None

    command = ApproveCommand(
        admin_response=response_text,
        result_upload=validated_result,
        processed_by_user_id=current_user.id,
    )

    try:
        return InformationRequestService.approve(session, request_id, command)
    except RuntimeError as exc:
        msg = str(exc)
        if "ditemukan" in msg:
            raise HTTPException(status_code=404, detail=msg) from exc
        if "wajib diberikan" in msg:
            raise HTTPException(status_code=422, detail=msg) from exc
        if "diproses" in msg:
            raise HTTPException(status_code=409, detail=msg) from exc
        if "terlalu panjang" in msg or "tidak valid" in msg:
            raise HTTPException(status_code=422, detail=msg) from exc
        raise HTTPException(status_code=422, detail=msg) from exc


@router.post("/permohonan/{request_id}/reject", response_model=AdminRequestDetail)
def reject_request(
    request_id: int,
    payload: RejectRequest,
    session: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> PermohonanInformasi:
    try:
        return InformationRequestService.reject(
            session, request_id, payload.rejection_reason, current_user.id
        )
    except RuntimeError as exc:
        msg = str(exc)
        if "ditemukan" in msg:
            raise HTTPException(status_code=404, detail=msg) from exc
        if "diproses" in msg:
            raise HTTPException(status_code=409, detail=msg) from exc
        raise HTTPException(status_code=422, detail=msg) from exc


@router.get("/berkas/{berkas_id}/download", response_class=FileResponse)
def download_private_file(berkas_id: int, session: Annotated[Session, Depends(get_db)]) -> FileResponse:
    file = session.get(BerkasDokumen, berkas_id)
    if not file:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    path = resolve_stored_file(file.storage_path)
    return FileResponse(
        path=path,
        filename=file.nama_file_asli,
        media_type=file.tipe_mime,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/keberatan", response_model=AdminObjectionList)
def list_objections(
    session: Annotated[Session, Depends(get_db)],
    status: str = "pending",
    page: int = 1,
    page_size: int = 10,
    search: str | None = None,
) -> AdminObjectionList:
    if page < 1 or page_size < 1 or page_size > 100:
        raise HTTPException(status_code=422, detail="Parameter pagination tidak valid")
    if status not in {"pending", "responded", "all"}:
        raise HTTPException(status_code=422, detail="Status tidak valid")
    filters = []
    if status != "all":
        filters.append(KeberatanInformasi.status == status)
    if search and (query := search.strip()):
        pattern = f"%{_escape_like(query.lower())}%"
        filters.append(
            or_(
                func.lower(KeberatanInformasi.ticket_number).like(pattern, escape="\\"),
                func.lower(KeberatanInformasi.nomor_permohonan).like(pattern, escape="\\"),
                func.lower(KeberatanInformasi.nama_lengkap).like(pattern, escape="\\"),
                func.lower(KeberatanInformasi.jenis_keberatan).like(pattern, escape="\\"),
            )
        )
    statement = select(KeberatanInformasi)
    count_statement = select(func.count(KeberatanInformasi.id))
    if filters:
        statement = statement.where(*filters)
        count_statement = count_statement.where(*filters)
    total = int(session.exec(count_statement).one())
    items = session.exec(
        statement.order_by(KeberatanInformasi.created_at.desc(), KeberatanInformasi.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return AdminObjectionList(items=items, total=total, page=page, page_size=page_size)


@router.get("/keberatan/{objection_id}", response_model=AdminObjectionDetail)
def get_objection(objection_id: int, session: Annotated[Session, Depends(get_db)]) -> KeberatanInformasi:
    return _get_objection_detail(session, objection_id)


@router.post("/keberatan/{objection_id}/respond", response_model=AdminObjectionDetail)
def respond_to_objection(
    objection_id: int,
    payload: RespondObjection,
    session: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> KeberatanInformasi:
    objection = _get_objection_detail(session, objection_id, lock=True)
    if objection.status != "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Keberatan sudah ditanggapi")
    now = utc_now()
    objection.status = "responded"
    objection.admin_response = payload.admin_response
    objection.processed_at = now
    objection.processed_by_user_id = current_user.id
    objection.updated_at = now
    session.add(objection)
    session.commit()
    return _get_objection_detail(session, objection_id)


@router.get("/keberatan/{objection_id}/berkas/download", response_class=FileResponse)
def download_objection_file(
    objection_id: int,
    session: Annotated[Session, Depends(get_db)],
) -> FileResponse:
    objection = _get_objection_detail(session, objection_id)
    file: BerkasKeberatan | None = objection.berkas
    if not file:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    path = resolve_stored_file(file.storage_path)
    return FileResponse(
        path=path,
        filename=file.nama_file_asli,
        media_type=file.tipe_mime,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/dashboard/summary", response_model=DashboardSummary)
def dashboard_summary(session: Annotated[Session, Depends(get_db)]) -> DashboardSummary:
    def count_requests(request_status: str | None = None) -> int:
        statement = select(func.count(PermohonanInformasi.id))
        if request_status:
            statement = statement.where(PermohonanInformasi.status == request_status)
        return int(session.exec(statement).one())

    def count_objections(objection_status: str | None = None) -> int:
        statement = select(func.count(KeberatanInformasi.id))
        if objection_status:
            statement = statement.where(KeberatanInformasi.status == objection_status)
        return int(session.exec(statement).one())

    return DashboardSummary(
        total=count_requests(),
        pending=count_requests("pending"),
        approved=count_requests("approved"),
        rejected=count_requests("rejected"),
        objections_total=count_objections(),
        objections_pending=count_objections("pending"),
        objections_responded=count_objections("responded"),
    )


@router.get("/dashboard/activity", response_model=list[ActivityPoint])
def dashboard_activity(
    session: Annotated[Session, Depends(get_db)],
    days: int = 30,
) -> list[ActivityPoint]:
    if days < 1 or days > 90:
        raise HTTPException(status_code=422, detail="Rentang hari harus antara 1 dan 90")
    today = utc_now().astimezone(JAKARTA_TZ).date()
    first_day = today - timedelta(days=days - 1)
    first_instant_utc = datetime.combine(first_day, datetime.min.time(), tzinfo=JAKARTA_TZ).astimezone(timezone.utc)
    request_dates = session.exec(
        select(PermohonanInformasi.created_at).where(PermohonanInformasi.created_at >= first_instant_utc)
    ).all()
    objection_dates = session.exec(
        select(KeberatanInformasi.created_at).where(KeberatanInformasi.created_at >= first_instant_utc)
    ).all()
    counts = {first_day + timedelta(days=index): {"requests": 0, "objections": 0} for index in range(days)}
    for key, created_values in (("requests", request_dates), ("objections", objection_dates)):
        for created_at in created_values:
            if created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=timezone.utc)
            created_date = created_at.astimezone(JAKARTA_TZ).date()
            if created_date in counts:
                counts[created_date][key] += 1
    return [
        ActivityPoint(date=day.isoformat(), requests=count["requests"], objections=count["objections"])
        for day, count in counts.items()
    ]


@router.get("/dashboard/recent", response_model=list[AdminRequestSummary])
def recent_requests(
    session: Annotated[Session, Depends(get_db)],
    limit: int = 5,
) -> list[PermohonanInformasi]:
    if limit < 1 or limit > 20:
        raise HTTPException(status_code=422, detail="Limit tidak valid")
    return list(
        session.exec(
            select(PermohonanInformasi)
            .order_by(PermohonanInformasi.created_at.desc(), PermohonanInformasi.id.desc())
            .limit(limit)
        ).all()
    )


@router.get("/dashboard/recent-objections", response_model=list[AdminObjectionSummary])
def recent_objections(
    session: Annotated[Session, Depends(get_db)],
    limit: int = 5,
) -> list[KeberatanInformasi]:
    if limit < 1 or limit > 20:
        raise HTTPException(status_code=422, detail="Limit tidak valid")
    return list(
        session.exec(
            select(KeberatanInformasi)
            .order_by(KeberatanInformasi.created_at.desc(), KeberatanInformasi.id.desc())
            .limit(limit)
        ).all()
    )
