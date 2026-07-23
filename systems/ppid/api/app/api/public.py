"""Public PPID submission, status, objection, and transparency endpoints."""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.core.uploads import (
    KTP_POLICY,
    OBJECTION_POLICY,
    TOR_POLICY,
    resolve_stored_file,
    save_upload,
    validate_upload,
)
from app.services.information_requests import (
    CreateInformationRequestCommand,
    InformationRequestDraft,
    InformationRequestService,
    StatusIdentifier,
)
from app.db.database import get_db
from app.models.keberatan import BerkasKeberatan, JENIS_KEBERATAN, KeberatanInformasi
from app.models.permohonan import BerkasDokumen, PermohonanInformasi
from app.schemas.portal import (
    ObjectionSubmissionRead,
    PublicArchiveList,
    PublicFileRead,
    PublicStatusRead,
    StatusLookup,
    SubmissionRead,
)

router = APIRouter(prefix="/public", tags=["public"])
ROMAN_MONTHS = ("", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII")
JAKARTA_TZ = ZoneInfo("Asia/Jakarta")
ACQUISITION_METHODS = {"melihat_membaca", "mendengarkan", "salinan"}
COPY_METHODS = {"ambil_langsung", "email", "pos", "kurir"}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _clean_required(value: str, label: str, min_length: int, max_length: int) -> str:
    value = value.strip()
    if len(value) < min_length:
        raise HTTPException(status_code=422, detail=f"{label} minimal {min_length} karakter")
    if len(value) > max_length:
        raise HTTPException(status_code=422, detail=f"{label} terlalu panjang")
    if any(ord(character) < 32 and character not in "\n\r\t" for character in value):
        raise HTTPException(status_code=422, detail=f"{label} mengandung karakter tidak valid")
    return value


def _validate_choice(value: str, label: str, allowed: set[str] | frozenset[str]) -> str:
    value = value.strip()
    if value not in allowed:
        raise HTTPException(status_code=422, detail=f"{label} tidak valid")
    return value


def _validate_email(value: str) -> str:
    try:
        return str(TypeAdapter(EmailStr).validate_python(value.strip()))
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="Alamat email tidak valid") from exc


def _validate_objection_phone(value: str) -> str:
    phone = value.strip()
    if len(phone) > 30 or not re.fullmatch(r"\+?[0-9][0-9\s().-]{7,24}", phone):
        raise HTTPException(status_code=422, detail="Nomor telepon tidak valid")
    return phone


def _numbered_ticket(record_id: int, created_at: datetime, code: str) -> str:
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    local_created_at = created_at.astimezone(JAKARTA_TZ)
    return f"{record_id:03d}/{code}/{ROMAN_MONTHS[local_created_at.month]}/{local_created_at.year}"


def _ticket_number(request_id: int, created_at: datetime) -> str:
    return _numbered_ticket(request_id, created_at, "PPID")


def _objection_ticket_number(objection_id: int, created_at: datetime) -> str:
    return _numbered_ticket(objection_id, created_at, "KBR")


def _file_response(file: BerkasDokumen | BerkasKeberatan) -> FileResponse:
    path = resolve_stored_file(file.storage_path)
    return FileResponse(
        path=path,
        filename=file.nama_file_asli,
        media_type=file.tipe_mime,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.post("/permohonan", response_model=SubmissionRead, status_code=status.HTTP_201_CREATED)
async def submit_request(
    session: Annotated[Session, Depends(get_db)],
    nama_lengkap: Annotated[str, Form()],
    nik: Annotated[str, Form()],
    alamat: Annotated[str, Form()],
    pekerjaan: Annotated[str, Form()],
    no_telpon: Annotated[str, Form()],
    email: Annotated[str, Form()],
    rincian_informasi: Annotated[str, Form()],
    tujuan_penggunaan: Annotated[str, Form()],
    cara_memperoleh: Annotated[str, Form()],
    cara_mendapatkan_salinan: Annotated[str, Form()],
    ktp: Annotated[UploadFile, File()],
    tor: Annotated[UploadFile | None, File()] = None,
) -> SubmissionRead:
    try:
        draft = InformationRequestDraft.model_validate({
            "nama_lengkap": nama_lengkap,
            "nik": nik,
            "alamat": alamat,
            "pekerjaan": pekerjaan,
            "no_telpon": no_telpon,
            "email": email,
            "rincian_informasi": rincian_informasi,
            "tujuan_penggunaan": tujuan_penggunaan,
            "cara_memperoleh": cara_memperoleh,
            "cara_mendapatkan_salinan": cara_mendapatkan_salinan,
        })
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc.errors())) from exc
    validation = InformationRequestService.validate(draft)
    if not validation.valid:
        raise HTTPException(status_code=422, detail=f"Kolom tidak valid: {', '.join(validation.missing_fields)}")

    validated_ktp = await validate_upload(ktp, KTP_POLICY, "KTP")
    validated_tor = await validate_upload(tor, TOR_POLICY, "ToR") if tor and tor.filename else None

    command = CreateInformationRequestCommand(
        draft=draft,
        source="public_portal",
        ktp_upload=validated_ktp,
        tor_upload=validated_tor,
    )

    try:
        result = InformationRequestService.create(session, command)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return SubmissionRead(
        id=result.id,
        ticket_number=result.ticket_number,
        status="pending",
        created_at=result.created_at,
    )


@router.post("/permohonan/status", response_model=PublicStatusRead)
def request_status(payload: StatusLookup, session: Annotated[Session, Depends(get_db)]) -> PublicStatusRead:
    identifier = StatusIdentifier(ticket_number=payload.ticket_number, nik=payload.nik)
    results = InformationRequestService.lookup(session, identifier)
    if not results:
        raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
    return results[0]


@router.post("/permohonan/hasil/{berkas_id}/download", response_class=FileResponse)
def download_result(
    berkas_id: int,
    payload: StatusLookup,
    session: Annotated[Session, Depends(get_db)],
) -> FileResponse:
    request = session.exec(
        select(PermohonanInformasi).where(
            PermohonanInformasi.ticket_number == payload.ticket_number,
            PermohonanInformasi.nik == payload.nik,
        )
    ).first()
    if not request:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    file = session.get(BerkasDokumen, berkas_id)
    if not file or file.permohonan_id != request.id or file.jenis_berkas != "result" or request.status != "approved":
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return _file_response(file)


@router.post("/keberatan", response_model=ObjectionSubmissionRead, status_code=status.HTTP_201_CREATED)
async def submit_objection(
    session: Annotated[Session, Depends(get_db)],
    nama_lengkap: Annotated[str, Form()],
    alamat: Annotated[str, Form()],
    no_telpon: Annotated[str, Form()],
    email: Annotated[str, Form()],
    nomor_permohonan: Annotated[str, Form()],
    jenis_keberatan: Annotated[str, Form()],
    alasan_keberatan: Annotated[str, Form()],
    kasus_posisi: Annotated[str, Form()],
    pernyataan_disetujui: Annotated[bool, Form()],
    file_pendukung: Annotated[UploadFile | None, File()] = None,
) -> ObjectionSubmissionRead:
    clean_name = _clean_required(nama_lengkap, "Nama lengkap", 2, 255)
    clean_email = _validate_email(email)
    request_ticket = _clean_required(nomor_permohonan, "Nomor permohonan", 1, 50).upper()
    if not pernyataan_disetujui:
        raise HTTPException(status_code=422, detail="Pernyataan wajib disetujui")

    request = session.exec(
        select(PermohonanInformasi).where(PermohonanInformasi.ticket_number == request_ticket)
    ).first()
    normalized_name = " ".join(clean_name.split()).casefold()
    if (
        request is None
        or " ".join(request.nama_lengkap.split()).casefold() != normalized_name
        or request.email.strip().casefold() != clean_email.casefold()
    ):
        raise HTTPException(
            status_code=404,
            detail="Permohonan tidak ditemukan atau data pengaju tidak sesuai",
        )
    if session.exec(
        select(KeberatanInformasi.id).where(KeberatanInformasi.permohonan_id == request.id)
    ).first() is not None:
        raise HTTPException(status_code=409, detail="Keberatan untuk permohonan ini sudah terdaftar")

    values = {
        "nama_lengkap": clean_name,
        "alamat": _clean_required(alamat, "Alamat", 5, 5_000),
        "no_telpon": _validate_objection_phone(no_telpon),
        "email": clean_email,
        "nomor_permohonan": request.ticket_number,
        "jenis_keberatan": _validate_choice(
            jenis_keberatan,
            "Jenis keberatan",
            frozenset(JENIS_KEBERATAN),
        ),
        "alasan_keberatan": _clean_required(alasan_keberatan, "Alasan keberatan", 10, 20_000),
        "kasus_posisi": _clean_required(kasus_posisi, "Kasus posisi", 10, 20_000),
        "pernyataan_disetujui": True,
    }
    validated_file = (
        await validate_upload(file_pendukung, OBJECTION_POLICY, "pendukung")
        if file_pendukung and file_pendukung.filename
        else None
    )
    created_at = utc_now()
    objection = KeberatanInformasi(
        ticket_number=f"PENDING-{uuid.uuid4().hex}",
        permohonan_id=request.id,
        created_at=created_at,
        updated_at=created_at,
        **values,
    )
    written_path: Path | None = None
    try:
        session.add(objection)
        session.flush()
        if objection.id is None:
            raise RuntimeError("Database tidak menghasilkan ID keberatan")
        objection.ticket_number = _objection_ticket_number(objection.id, created_at)
        if validated_file:
            storage_path, written_path = save_upload(
                validated_file,
                objection.id,
                "pendukung",
                collection="objections",
            )
            session.add(
                BerkasKeberatan(
                    keberatan_id=objection.id,
                    nama_file_asli=validated_file.original_name,
                    storage_path=storage_path,
                    tipe_mime=validated_file.mime_type,
                    ukuran_file=validated_file.size,
                )
            )
        response = ObjectionSubmissionRead(
            id=objection.id,
            ticket_number=objection.ticket_number,
            status="pending",
            created_at=created_at,
        )
        session.commit()
        return response
    except IntegrityError as exc:
        session.rollback()
        if written_path:
            written_path.unlink(missing_ok=True)
        raise HTTPException(status_code=409, detail="Keberatan untuk permohonan ini sudah terdaftar") from exc
    except Exception:
        session.rollback()
        if written_path:
            written_path.unlink(missing_ok=True)
        raise


@router.get("/data-permohonan", response_model=PublicArchiveList)
def completed_request_archive(
    session: Annotated[Session, Depends(get_db)],
    page: int = 1,
    page_size: int = 10,
    search: str | None = None,
    decision: str = "all",
    year: str | None = None,
) -> PublicArchiveList:
    if page < 1 or page_size < 1 or page_size > 100:
        raise HTTPException(status_code=422, detail="Parameter pagination tidak valid")
    if decision not in {"all", "approved", "rejected"}:
        raise HTTPException(status_code=422, detail="Keputusan tidak valid")

    selected_year: int | None = None
    if year and year != "all":
        try:
            selected_year = int(year)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Tahun tidak valid") from exc
        if selected_year < 2000 or selected_year > 2100:
            raise HTTPException(status_code=422, detail="Tahun tidak valid")

    filters = [
        PermohonanInformasi.status.in_(("approved", "rejected")),
        PermohonanInformasi.processed_at.is_not(None),
    ]
    if decision != "all":
        filters.append(PermohonanInformasi.status == decision)
    if search and (query := search.strip()):
        pattern = f"%{_escape_like(query.lower())}%"
        filters.append(
            or_(
                func.lower(PermohonanInformasi.ticket_number).like(pattern, escape="\\"),
                func.lower(PermohonanInformasi.rincian_informasi).like(pattern, escape="\\"),
            )
        )
    if selected_year is not None:
        first = datetime(selected_year, 1, 1, tzinfo=JAKARTA_TZ).astimezone(timezone.utc)
        after = datetime(selected_year + 1, 1, 1, tzinfo=JAKARTA_TZ).astimezone(timezone.utc)
        filters.extend((PermohonanInformasi.processed_at >= first, PermohonanInformasi.processed_at < after))

    statement = select(PermohonanInformasi).where(*filters)
    count_statement = select(func.count(PermohonanInformasi.id)).where(*filters)
    total = int(session.exec(count_statement).one())
    items = list(
        session.exec(
            statement.order_by(PermohonanInformasi.processed_at.desc(), PermohonanInformasi.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )
    processed_values = session.exec(
        select(PermohonanInformasi.processed_at).where(
            PermohonanInformasi.status.in_(("approved", "rejected")),
            PermohonanInformasi.processed_at.is_not(None),
        )
    ).all()
    years = sorted(
        {
            (value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value)
            .astimezone(JAKARTA_TZ)
            .year
            for value in processed_values
            if value is not None
        },
        reverse=True,
    )
    return PublicArchiveList(items=items, total=total, page=page, page_size=page_size, years=years)
