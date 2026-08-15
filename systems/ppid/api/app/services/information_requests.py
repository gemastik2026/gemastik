from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, EmailStr, Field, TypeAdapter, ValidationError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.core.uploads import ValidatedUpload, save_upload
from app.models.permohonan import BerkasDokumen, PermohonanInformasi
from app.schemas.portal import PublicFileRead, PublicStatusRead
from app.services.information_request_policy import (
    TOR_REQUIRED_MESSAGE,
    tor_required_for_purpose,
)

ROMAN_MONTHS = ("", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII")
JAKARTA_TZ = ZoneInfo("Asia/Jakarta")
ACQUISITION_METHODS = {"melihat_membaca", "mendengarkan", "salinan"}
COPY_METHODS = {"ambil_langsung", "email", "pos", "kurir"}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _numbered_ticket(record_id: int, created_at: datetime, code: str) -> str:
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    local_created_at = created_at.astimezone(JAKARTA_TZ)
    return f"{record_id:03d}/{code}/{ROMAN_MONTHS[local_created_at.month]}/{local_created_at.year}"


def _ticket_number(request_id: int, created_at: datetime) -> str:
    return _numbered_ticket(request_id, created_at, "PPID")


def _reject_control_characters(value: str) -> bool:
    return any(ord(character) < 32 and character not in "\n\r\t" for character in value)


class InformationRequestDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nama_lengkap: str = Field(min_length=1, max_length=255)
    nik: str = Field(pattern=r"^\d{16}$")
    alamat: str = Field(min_length=1, max_length=5000)
    pekerjaan: str = Field(min_length=1, max_length=255)
    no_telpon: str = Field(pattern=r"^\d{8,15}$")
    email: str = Field(max_length=255)
    rincian_informasi: str = Field(min_length=1, max_length=20000)
    tujuan_penggunaan: str = Field(min_length=1, max_length=20000)
    cara_memperoleh: Literal["melihat_membaca", "mendengarkan", "salinan"]
    cara_mendapatkan_salinan: Literal["ambil_langsung", "email", "pos", "kurir"]


class ValidationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    valid: bool
    missing_fields: list[str]
    issues: list[str] = Field(default_factory=list)


class StatusIdentifier(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket_number: str | None = None
    nik: str | None = None


class ApproveCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)
    admin_response: str | None = None
    result_upload: ValidatedUpload | None = None
    processed_by_user_id: int


class CreateInformationRequestCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)
    draft: InformationRequestDraft
    source: Literal["public_portal", "gov_agent"]
    ktp_upload: ValidatedUpload | None = None
    tor_upload: ValidatedUpload | None = None


class InformationRequestService:

    _FIELD_RULES: dict[str, tuple[int, int]] = {
        "nama_lengkap": (2, 255),
        "alamat": (5, 5000),
        "pekerjaan": (2, 255),
        "rincian_informasi": (10, 20000),
        "tujuan_penggunaan": (5, 20000),
    }

    @staticmethod
    def validate(draft: InformationRequestDraft) -> ValidationResult:
        missing: list[str] = []

        try:
            TypeAdapter(EmailStr).validate_python(draft.email.strip())
        except (ValidationError, ValueError):
            missing.append("email")

        for field_name in (
            "nama_lengkap", "nik", "alamat", "pekerjaan", "no_telpon",
            "rincian_informasi", "tujuan_penggunaan",
        ):
            value = getattr(draft, field_name)
            if not isinstance(value, str) or not value.strip():
                missing.append(field_name)
                continue
            if field_name == "nik":
                if not re.fullmatch(r"\d{16}", value.strip()):
                    missing.append(field_name)
            elif field_name == "no_telpon":
                if not re.fullmatch(r"\d{8,15}", value.strip()):
                    missing.append(field_name)
            elif field_name in InformationRequestService._FIELD_RULES:
                lo, hi = InformationRequestService._FIELD_RULES[field_name]
                stripped = value.strip()
                if len(stripped) < lo or len(stripped) > hi:
                    missing.append(field_name)
                elif _reject_control_characters(stripped):
                    missing.append(field_name)
            else:
                if _reject_control_characters(value):
                    missing.append(field_name)

        for field_name in ("cara_memperoleh", "cara_mendapatkan_salinan"):
            value = getattr(draft, field_name)
            allowed = ACQUISITION_METHODS if field_name == "cara_memperoleh" else COPY_METHODS
            if value not in allowed:
                missing.append(field_name)

        return ValidationResult(valid=len(missing) == 0, missing_fields=missing, issues=missing)

    @staticmethod
    def create(session: Session, command: CreateInformationRequestCommand) -> PermohonanInformasi:
        draft = command.draft

        if command.source == "public_portal" and command.ktp_upload is None:
            raise ValueError("KTP wajib diunggah untuk permohonan publik")
        if tor_required_for_purpose(draft.tujuan_penggunaan) and command.tor_upload is None:
            raise ValueError(TOR_REQUIRED_MESSAGE)

        created_at = utc_now()
        request = PermohonanInformasi(
            ticket_number=f"PENDING-{uuid.uuid4().hex}",
            created_at=created_at,
            updated_at=created_at,
            nama_lengkap=draft.nama_lengkap.strip(),
            nik=draft.nik.strip(),
            alamat=draft.alamat.strip(),
            pekerjaan=draft.pekerjaan.strip(),
            no_telpon=draft.no_telpon.strip(),
            email=draft.email.strip(),
            rincian_informasi=draft.rincian_informasi.strip(),
            tujuan_penggunaan=draft.tujuan_penggunaan.strip(),
            cara_memperoleh=draft.cara_memperoleh,
            cara_mendapatkan_salinan=draft.cara_mendapatkan_salinan,
        )
        written_files: list[Path] = []
        try:
            session.add(request)
            session.flush()
            if request.id is None:
                raise RuntimeError("Database tidak menghasilkan ID permohonan")
            request.ticket_number = _ticket_number(request.id, created_at)

            for jenis, validated in (
                ("ktp", command.ktp_upload),
                ("tor", command.tor_upload),
            ):
                if validated is None:
                    continue
                storage_path, physical_path = save_upload(validated, request.id, jenis)
                written_files.append(physical_path)
                session.add(
                    BerkasDokumen(
                        permohonan_id=request.id,
                        jenis_berkas=jenis,
                        nama_file_asli=validated.original_name,
                        storage_path=storage_path,
                        tipe_mime=validated.mime_type,
                        ukuran_file=validated.size,
                    )
                )
            session.add(request)
            session.commit()
            return request
        except Exception:
            session.rollback()
            for path in written_files:
                path.unlink(missing_ok=True)
            raise

    @staticmethod
    def lookup(
        session: Session,
        identifier: StatusIdentifier,
        *,
        page: int = 1,
        page_size: int = 10,
    ) -> list[PublicStatusRead]:
        if identifier.ticket_number and identifier.nik:
            request = session.exec(
                select(PermohonanInformasi).where(
                    PermohonanInformasi.ticket_number == identifier.ticket_number.strip().upper(),
                    PermohonanInformasi.nik == identifier.nik.strip(),
                )
            ).first()
            if not request:
                return []
            result = next(
                (file for file in request.berkas if file.jenis_berkas == "result"), None
            )
            result_read = (
                PublicFileRead.model_validate(result, from_attributes=True)
                if result and request.status == "approved"
                else None
            )
            return [
                PublicStatusRead(
                    ticket_number=request.ticket_number,
                    rincian_informasi=request.rincian_informasi,
                    status=request.status,
                    created_at=request.created_at,
                    processed_at=request.processed_at,
                    admin_response=request.admin_response,
                    rejection_reason=request.rejection_reason,
                    result_file=result_read,
                )
            ]

        if identifier.nik:
            items = session.exec(
                select(PermohonanInformasi)
                .where(PermohonanInformasi.nik == identifier.nik.strip())
                .order_by(PermohonanInformasi.created_at.desc())
                .order_by(PermohonanInformasi.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            ).all()
            results: list[PublicStatusRead] = []
            for req in items:
                result = next(
                    (file for file in req.berkas if file.jenis_berkas == "result"), None
                )
                result_read = (
                    PublicFileRead.model_validate(result, from_attributes=True)
                    if result and req.status == "approved"
                    else None
                )
                results.append(
                    PublicStatusRead(
                        ticket_number=req.ticket_number,
                        rincian_informasi=req.rincian_informasi,
                        status=req.status,
                        created_at=req.created_at,
                        processed_at=req.processed_at,
                        admin_response=req.admin_response,
                        rejection_reason=req.rejection_reason,
                        result_file=result_read,
                    )
                )
            return results

        return []

    @staticmethod
    def approve(session: Session, request_id: int, command: ApproveCommand) -> PermohonanInformasi:
        statement = (
            select(PermohonanInformasi)
            .where(PermohonanInformasi.id == request_id)
            .options(selectinload(PermohonanInformasi.berkas))  # type: ignore[arg-type]
            .with_for_update()
        )
        request = session.exec(statement).first()
        if not request:
            raise RuntimeError("Permohonan tidak ditemukan")

        if request.status != "pending":
            raise RuntimeError("Permohonan sudah diproses")

        if not command.admin_response and not command.result_upload:
            raise RuntimeError("Jawaban teks atau berkas hasil wajib diberikan")

        if command.admin_response:
            if len(command.admin_response) > 20_000:
                raise RuntimeError("Jawaban admin terlalu panjang")
            if _reject_control_characters(command.admin_response):
                raise RuntimeError("Jawaban admin mengandung karakter tidak valid")

        written_path: Path | None = None
        try:
            if command.result_upload:
                storage_path, written_path = save_upload(
                    command.result_upload, request_id, "result"
                )
                session.add(
                    BerkasDokumen(
                        permohonan_id=request_id,
                        jenis_berkas="result",
                        nama_file_asli=command.result_upload.original_name,
                        storage_path=storage_path,
                        tipe_mime=command.result_upload.mime_type,
                        ukuran_file=command.result_upload.size,
                    )
                )
            now = utc_now()
            request.status = "approved"
            request.admin_response = command.admin_response
            request.rejection_reason = None
            request.processed_at = now
            request.processed_by_user_id = command.processed_by_user_id
            request.updated_at = now
            session.add(request)
            session.commit()
        except Exception:
            session.rollback()
            if written_path:
                written_path.unlink(missing_ok=True)
            raise
        return request

    @staticmethod
    def reject(
        session: Session,
        request_id: int,
        reason: str,
        processed_by_user_id: int,
    ) -> PermohonanInformasi:
        statement = (
            select(PermohonanInformasi)
            .where(PermohonanInformasi.id == request_id)
            .options(selectinload(PermohonanInformasi.berkas))  # type: ignore[arg-type]
            .with_for_update()
        )
        request = session.exec(statement).first()
        if not request:
            raise RuntimeError("Permohonan tidak ditemukan")

        if request.status != "pending":
            raise RuntimeError("Permohonan sudah diproses")

        now = utc_now()
        request.status = "rejected"
        request.rejection_reason = reason
        request.admin_response = None
        request.processed_at = now
        request.processed_by_user_id = processed_by_user_id
        request.updated_at = now
        session.add(request)
        session.commit()
        return request
