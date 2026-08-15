from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.core.uploads import ValidatedUpload, save_upload
from app.models.keberatan import BerkasKeberatan, JENIS_KEBERATAN, KeberatanInformasi
from app.models.permohonan import PermohonanInformasi

JAKARTA_TZ = ZoneInfo("Asia/Jakarta")
ROMAN_MONTHS = ("", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII")


class ObjectionNotFoundError(ValueError):
    pass


class ObjectionAlreadyExistsError(ValueError):
    pass


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _objection_ticket_number(objection_id: int, created_at: datetime) -> str:
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    local_created_at = created_at.astimezone(JAKARTA_TZ)
    return (
        f"{objection_id:03d}/KBR/"
        f"{ROMAN_MONTHS[local_created_at.month]}/{local_created_at.year}"
    )


def _normalize_required(value: str) -> str:
    value = value.strip()
    if any(ord(character) < 32 and character not in "\n\r\t" for character in value):
        raise ValueError("Nilai mengandung karakter tidak valid")
    return value


class ObjectionDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nomor_permohonan: str = Field(min_length=1, max_length=50)
    nama_lengkap: str = Field(min_length=2, max_length=255)
    email: str = Field(max_length=255)
    alamat: str = Field(min_length=5, max_length=5_000)
    no_telpon: str = Field(min_length=8, max_length=30)
    jenis_keberatan: str = Field(min_length=1, max_length=100)
    alasan_keberatan: str = Field(min_length=10, max_length=20_000)
    kasus_posisi: str = Field(min_length=10, max_length=20_000)

    @field_validator(
        "nomor_permohonan",
        "nama_lengkap",
        "alamat",
        "no_telpon",
        "jenis_keberatan",
        "alasan_keberatan",
        "kasus_posisi",
    )
    @classmethod
    def normalize_text(cls, value: str) -> str:
        return _normalize_required(value)

    @field_validator("nomor_permohonan")
    @classmethod
    def normalize_ticket(cls, value: str) -> str:
        return value.upper()

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        try:
            return str(TypeAdapter(EmailStr).validate_python(value.strip()))
        except (ValidationError, ValueError) as exc:
            raise ValueError("Alamat email tidak valid") from exc

    @field_validator("no_telpon")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        if not re.fullmatch(r"\+?[0-9][0-9\s().-]{7,24}", value):
            raise ValueError("Nomor telepon tidak valid")
        return value

    @field_validator("jenis_keberatan")
    @classmethod
    def validate_objection_type(cls, value: str) -> str:
        if value not in JENIS_KEBERATAN:
            raise ValueError("Jenis keberatan tidak valid")
        return value


class ObjectionValidationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    valid: bool
    missing_fields: list[str]
    issues: list[str] = Field(default_factory=list)


class CreateObjectionCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)

    draft: ObjectionDraft
    ktp_upload: ValidatedUpload | None = None
    supporting_upload: ValidatedUpload | None = None


class ObjectionService:
    @staticmethod
    def validate(
        session: Session,
        draft: ObjectionDraft,
    ) -> ObjectionValidationResult:
        request = session.exec(
            select(PermohonanInformasi).where(
                PermohonanInformasi.ticket_number == draft.nomor_permohonan
            )
        ).first()
        normalized_name = " ".join(draft.nama_lengkap.split()).casefold()
        identity_matches = (
            request is not None
            and " ".join(request.nama_lengkap.split()).casefold() == normalized_name
            and request.email.strip().casefold() == draft.email.casefold()
        )
        if not identity_matches:
            issue = "Permohonan tidak ditemukan atau data pengaju tidak sesuai"
            return ObjectionValidationResult(
                valid=False,
                missing_fields=["nomor_permohonan"],
                issues=[issue],
            )

        existing = session.exec(
            select(KeberatanInformasi.id).where(
                KeberatanInformasi.permohonan_id == request.id
            )
        ).first()
        if existing is not None:
            issue = "Keberatan untuk permohonan ini sudah terdaftar"
            return ObjectionValidationResult(
                valid=False,
                missing_fields=["nomor_permohonan"],
                issues=[issue],
            )

        return ObjectionValidationResult(valid=True, missing_fields=[])

    @staticmethod
    def create(
        session: Session,
        command: CreateObjectionCommand,
    ) -> KeberatanInformasi:
        draft = command.draft
        request = session.exec(
            select(PermohonanInformasi).where(
                PermohonanInformasi.ticket_number == draft.nomor_permohonan
            )
        ).first()
        normalized_name = " ".join(draft.nama_lengkap.split()).casefold()
        if (
            request is None
            or " ".join(request.nama_lengkap.split()).casefold() != normalized_name
            or request.email.strip().casefold() != draft.email.casefold()
        ):
            raise ObjectionNotFoundError(
                "Permohonan tidak ditemukan atau data pengaju tidak sesuai"
            )

        existing = session.exec(
            select(KeberatanInformasi.id).where(
                KeberatanInformasi.permohonan_id == request.id
            )
        ).first()
        if existing is not None:
            raise ObjectionAlreadyExistsError(
                "Keberatan untuk permohonan ini sudah terdaftar"
            )

        created_at = utc_now()
        objection = KeberatanInformasi(
            ticket_number=f"PENDING-{uuid.uuid4().hex}",
            permohonan_id=request.id,
            nomor_permohonan=request.ticket_number,
            nama_lengkap=draft.nama_lengkap,
            alamat=draft.alamat,
            no_telpon=draft.no_telpon,
            email=draft.email,
            jenis_keberatan=draft.jenis_keberatan,
            alasan_keberatan=draft.alasan_keberatan,
            kasus_posisi=draft.kasus_posisi,
            pernyataan_disetujui=True,
            created_at=created_at,
            updated_at=created_at,
        )
        written_paths: list[Path] = []
        try:
            session.add(objection)
            session.flush()
            if objection.id is None:
                raise RuntimeError("Database tidak menghasilkan ID keberatan")
            objection.ticket_number = _objection_ticket_number(
                objection.id,
                created_at,
            )
            attachments = (
                ("ktp", "ktp", command.ktp_upload),
                ("dokumen_pendukung", "pendukung", command.supporting_upload),
            )
            for field_key, storage_prefix, upload in attachments:
                if upload is None:
                    continue
                storage_path, written_path = save_upload(
                    upload,
                    objection.id,
                    storage_prefix,
                    collection="objections",
                )
                written_paths.append(written_path)
                session.add(
                    BerkasKeberatan(
                        keberatan_id=objection.id,
                        jenis_berkas=field_key,
                        nama_file_asli=upload.original_name,
                        storage_path=storage_path,
                        tipe_mime=upload.mime_type,
                        ukuran_file=upload.size,
                    )
                )
            session.add(objection)
            session.commit()
            return objection
        except IntegrityError as exc:
            session.rollback()
            for written_path in written_paths:
                written_path.unlink(missing_ok=True)
            raise ObjectionAlreadyExistsError(
                "Keberatan untuk permohonan ini sudah terdaftar"
            ) from exc
        except Exception:
            session.rollback()
            for written_path in written_paths:
                written_path.unlink(missing_ok=True)
            raise
