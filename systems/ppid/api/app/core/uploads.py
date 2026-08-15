"""Validation and private storage helpers for uploaded request documents."""

from __future__ import annotations

import re
import uuid
import zipfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path, PurePosixPath

from fastapi import HTTPException, UploadFile, status

from app.core.config import settings


@dataclass(frozen=True)
class UploadPolicy:
    extensions: frozenset[str]
    mime_by_extension: dict[str, frozenset[str]]
    max_bytes: int


KTP_POLICY = UploadPolicy(
    extensions=frozenset({".jpg", ".jpeg", ".png", ".pdf"}),
    mime_by_extension={
        ".jpg": frozenset({"image/jpeg"}),
        ".jpeg": frozenset({"image/jpeg"}),
        ".png": frozenset({"image/png"}),
        ".pdf": frozenset({"application/pdf"}),
    },
    max_bytes=5 * 1024 * 1024,
)

OFFICE_MIME = {
    ".pdf": frozenset({"application/pdf"}),
    ".doc": frozenset({"application/msword"}),
    ".docx": frozenset({"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}),
    ".xls": frozenset({"application/vnd.ms-excel"}),
    ".xlsx": frozenset({"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),
}

TOR_POLICY = UploadPolicy(
    extensions=frozenset({".pdf", ".doc", ".docx"}),
    mime_by_extension={key: OFFICE_MIME[key] for key in (".pdf", ".doc", ".docx")},
    max_bytes=10 * 1024 * 1024,
)

RESULT_POLICY = UploadPolicy(
    extensions=frozenset(OFFICE_MIME),
    mime_by_extension=OFFICE_MIME,
    max_bytes=20 * 1024 * 1024,
)

OBJECTION_MIME = {
    **{key: OFFICE_MIME[key] for key in (".pdf", ".doc", ".docx")},
    ".jpg": frozenset({"image/jpeg"}),
    ".jpeg": frozenset({"image/jpeg"}),
    ".png": frozenset({"image/png"}),
}

OBJECTION_POLICY = UploadPolicy(
    extensions=frozenset(OBJECTION_MIME),
    mime_by_extension=OBJECTION_MIME,
    max_bytes=10 * 1024 * 1024,
)

# Objection attachments have two independent, optional slots. Keep the
# existing broad public ``file_pendukung`` policy intact for compatibility,
# while the integration/MCP contract uses the narrower per-slot policies.
OBJECTION_KTP_POLICY = KTP_POLICY
OBJECTION_SUPPORTING_POLICY = TOR_POLICY


@dataclass(frozen=True)
class ValidatedUpload:
    original_name: str
    extension: str
    mime_type: str
    content: bytes

    @property
    def size(self) -> int:
        return len(self.content)


def _safe_basename(filename: str) -> str:
    # Convert Windows separators before taking the basename on every platform.
    basename = PurePosixPath(filename.replace("\\", "/")).name.strip()
    basename = re.sub(r"[^A-Za-z0-9._-]+", "_", basename)
    basename = basename.lstrip(".")[:180]
    if not basename or basename in {".", ".."}:
        raise HTTPException(status_code=422, detail="Nama file tidak valid")
    return basename


def _has_valid_signature(extension: str, content: bytes) -> bool:
    if extension == ".pdf":
        return content.startswith(b"%PDF-")
    if extension in {".jpg", ".jpeg"}:
        return content.startswith(b"\xff\xd8\xff")
    if extension == ".png":
        return content.startswith(b"\x89PNG\r\n\x1a\n")
    if extension in {".doc", ".xls"}:
        return content.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
    if extension in {".docx", ".xlsx"}:
        if not content.startswith(b"PK\x03\x04"):
            return False
        try:
            with zipfile.ZipFile(BytesIO(content)) as archive:
                names = set(archive.namelist())
                if "[Content_Types].xml" not in names:
                    return False
                required_prefix = "word/" if extension == ".docx" else "xl/"
                return any(name.startswith(required_prefix) for name in names)
        except (zipfile.BadZipFile, OSError):
            return False
    return False


async def validate_upload(upload: UploadFile, policy: UploadPolicy, label: str) -> ValidatedUpload:
    if not upload.filename:
        raise HTTPException(status_code=422, detail=f"Berkas {label} wajib memiliki nama file")

    original_name = _safe_basename(upload.filename)
    extension = Path(original_name).suffix.lower()
    if extension not in policy.extensions:
        raise HTTPException(status_code=422, detail=f"Format berkas {label} tidak didukung")

    mime_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
    if mime_type not in policy.mime_by_extension[extension]:
        raise HTTPException(status_code=422, detail=f"Tipe MIME berkas {label} tidak sesuai")

    chunks: list[bytes] = []
    size = 0
    while chunk := await upload.read(64 * 1024):
        size += len(chunk)
        if size > policy.max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"Ukuran berkas {label} melebihi batas",
            )
        chunks.append(chunk)

    content = b"".join(chunks)
    if not content or not _has_valid_signature(extension, content):
        raise HTTPException(status_code=422, detail=f"Isi berkas {label} tidak valid")

    return ValidatedUpload(original_name, extension, mime_type, content)


def save_upload(
    upload: ValidatedUpload,
    record_id: int,
    jenis: str,
    *,
    collection: str = "applications",
) -> tuple[str, Path]:
    if collection not in {"applications", "objections"}:
        raise RuntimeError("Koleksi upload tidak valid")
    root = settings.UPLOAD_DIR.resolve()
    relative_dir = Path(collection) / str(record_id)
    target_dir = (root / relative_dir).resolve()
    if not target_dir.is_relative_to(root):
        raise RuntimeError("Direktori upload berada di luar UPLOAD_DIR")
    target_dir.mkdir(parents=True, exist_ok=True)

    stored_name = f"{jenis}_{uuid.uuid4().hex[:8]}_{upload.original_name}"
    target = (target_dir / stored_name).resolve()
    if not target.is_relative_to(root):
        raise RuntimeError("Path upload tidak aman")
    created = False
    try:
        with target.open("xb") as handle:
            created = True
            handle.write(upload.content)
    except Exception:
        if created:
            target.unlink(missing_ok=True)
        raise

    storage_path = (relative_dir / stored_name).as_posix()
    return storage_path, target


def resolve_stored_file(storage_path: str) -> Path:
    relative = Path(storage_path)
    if relative.is_absolute() or ".." in relative.parts:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    root = settings.UPLOAD_DIR.resolve()
    target = (root / relative).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return target
