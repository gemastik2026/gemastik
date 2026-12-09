from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os
import re
import tempfile
from pathlib import Path
from uuid import uuid4

from .schemas import DocumentInput

MAX_DOCUMENT_BYTES = 10_485_760
BASE64_RE = re.compile(r"^[A-Za-z0-9+/]*={0,2}$")
SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class DocumentInputError(ValueError):
    """Raised when a document payload cannot be safely persisted."""


def _safe_metadata(document: DocumentInput) -> dict[str, object]:
    return {
        "field_key": document.field_key,
        "filename": document.filename,
        "mime_type": document.mime_type,
        "size_bytes": document.size_bytes,
    }


def _decode(document: DocumentInput) -> bytes:
    if (document.data is None) != (document.sha256 is None):
        raise DocumentInputError("Berkas tidak valid")
    if document.data is None or document.sha256 is None:
        return b""
    if not BASE64_RE.fullmatch(document.data) or not SHA256_RE.fullmatch(document.sha256):
        raise DocumentInputError("Berkas tidak valid")
    try:
        content = base64.b64decode(document.data, validate=True)
    except (ValueError, binascii.Error) as error:
        raise DocumentInputError("Berkas tidak valid") from error
    if not content or len(content) > MAX_DOCUMENT_BYTES or len(content) != document.size_bytes:
        raise DocumentInputError("Berkas tidak valid")
    digest = hashlib.sha256(content).hexdigest()
    if not hmac.compare_digest(digest, document.sha256.lower()):
        raise DocumentInputError("Berkas tidak valid")
    return content


def _safe_path(root: Path, storage_key: str) -> Path | None:
    root = root.resolve()
    candidate = (root / storage_key).resolve()
    return candidate if candidate.is_relative_to(root) else None


def remove_persisted_documents(root: Path, documents: list[dict[str, object]]) -> None:
    for document in documents:
        storage_key = document.get("storage_key")
        if not isinstance(storage_key, str):
            continue
        path = _safe_path(root, storage_key)
        if path is None:
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError:
            continue


def persist_documents(
    root: Path, application_id: str, documents: list[DocumentInput]
) -> list[dict[str, object]]:
    root.mkdir(parents=True, exist_ok=True)
    stored: list[dict[str, object]] = []
    try:
        for document in documents:
            metadata = _safe_metadata(document)
            if document.data is None and document.sha256 is None:
                stored.append(metadata)
                continue

            content = _decode(document)
            document_id = str(uuid4())
            storage_key = f"{application_id}/{document_id}"
            destination = _safe_path(root, storage_key)
            if destination is None:
                raise DocumentInputError("Berkas tidak valid")
            destination.parent.mkdir(parents=True, exist_ok=True)
            file_descriptor, temporary_name = tempfile.mkstemp(
                prefix=f".{document_id}.", dir=destination.parent
            )
            try:
                with os.fdopen(file_descriptor, "wb") as handle:
                    handle.write(content)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(temporary_name, destination)
            except Exception:
                try:
                    os.unlink(temporary_name)
                except FileNotFoundError:
                    pass
                raise
            stored.append(
                {
                    **metadata,
                    "document_id": document_id,
                    "storage_key": storage_key,
                    "sha256": document.sha256.lower(),
                }
            )
    except Exception as error:
        remove_persisted_documents(root, stored)
        if isinstance(error, DocumentInputError):
            raise
        raise DocumentInputError("Berkas tidak dapat disimpan") from error
    return stored


def document_path(root: Path, document: dict[str, object]) -> Path | None:
    storage_key = document.get("storage_key")
    if not isinstance(storage_key, str):
        return None
    return _safe_path(root, storage_key)
