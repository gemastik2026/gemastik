import asyncio
import hashlib
import inspect
import io
import zipfile
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from PIL import Image
from pypdf import PdfWriter

from app.admission import AdmissionController
from app.contracts import DocumentMediaType, DocumentMetadata
from app.documents import (
    IMAGE_TYPES,
    OFFICE_TYPES,
    DocumentError,
    DocumentService,
    inspect_document,
    inspect_image,
    inspect_office,
    opaque_filename,
)
from app.main import register_document

KEY = "a" * 64
CHECKSUM = hashlib.sha256(b"plain text").hexdigest()


def metadata(checksum: str = CHECKSUM) -> DocumentMetadata:
    return DocumentMetadata(
        documentKey=KEY,
        filename="policy.txt",
        mediaType="text/plain",
        contentChecksum=checksum,
        pipelineHash="b" * 64,
    )


def valid_fixture(media_type: DocumentMediaType) -> tuple[DocumentMetadata, bytes]:
    suffix = {
        "application/pdf": ".pdf",
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        **OFFICE_TYPES,
    }[media_type]
    buffer = io.BytesIO()
    if media_type == "application/pdf":
        writer = PdfWriter()
        writer.add_blank_page(width=10, height=10)
        writer.write(buffer)
    elif media_type.startswith("image/"):
        image_format = {
            "image/png": "PNG",
            "image/jpeg": "JPEG",
            "image/webp": "WEBP",
        }[media_type]
        Image.new("RGB", (10, 10)).save(buffer, format=image_format)
    else:
        required_member = {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": (
                "word/document.xml"
            ),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation": (
                "ppt/presentation.xml"
            ),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": (
                "xl/workbook.xml"
            ),
        }[media_type]
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(required_member, b"<document/>")
    body = buffer.getvalue()
    return (
        DocumentMetadata(
            documentKey=KEY,
            filename=f"policy{suffix}",
            mediaType=media_type,
            contentChecksum=hashlib.sha256(body).hexdigest(),
            pipelineHash="b" * 64,
        ),
        body,
    )


def test_document_service_has_no_converter_constructor_parameters() -> None:
    parameters = inspect.signature(DocumentService.__init__).parameters
    assert "office_converter" not in parameters
    assert "converter_data_dir" not in parameters


@pytest.mark.parametrize(
    ("media_type", "suffix"),
    [
        ("application/pdf", ".pdf"),
        ("image/png", ".png"),
        ("image/jpeg", ".jpg"),
        ("image/webp", ".webp"),
        (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".docx",
        ),
        (
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ".pptx",
        ),
        (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".xlsx",
        ),
    ],
)
@pytest.mark.asyncio
async def test_supported_binary_is_enqueued_without_conversion(
    media_type: DocumentMediaType,
    suffix: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    metadata_value, body = valid_fixture(media_type)
    release = asyncio.Event()
    rag = AsyncMock()
    rag.workspace = "f" * 64
    rag.apipeline_process_enqueue_documents.side_effect = release.wait
    background: set[asyncio.Task[None]] = set()
    service = DocumentService(
        tmp_path,
        background,
        AdmissionController(),
        input_root=tmp_path / "inputs",
    )
    service._enqueue_file = AsyncMock(return_value=(True, "track-1"))
    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: media_type,
    )

    await service.enqueue(rag, metadata_value, body)

    path = service.input_root / rag.workspace / f"{metadata_value.documentKey}{suffix}"
    assert path.read_bytes() == body
    release.set()
    await asyncio.gather(*list(background))


@pytest.mark.asyncio
async def test_register_document_revives_a_purged_retry() -> None:
    pool = AsyncMock()
    pool.fetchrow.return_value = {
        "document_key": KEY,
        "media_type": "text/plain",
        "content_checksum": CHECKSUM,
        "pipeline_hash": "b" * 64,
        "deleted_at": object(),
    }

    await register_document(pool, "f" * 64, metadata())

    assert pool.execute.await_count == 2
    retry_statement = pool.execute.await_args_list[1].args[0]
    assert "deleted_at = null" in retry_statement


def test_rejects_checksum_mismatch_and_pdf_page_limit(tmp_path: Path) -> None:
    with pytest.raises(DocumentError, match="INVALID_DOCUMENT"):
        inspect_document(b"plain text", metadata("c" * 64), 20_971_520, 500, 500, 25_000_000)

    pdf = tmp_path / "large.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    writer.add_blank_page(width=10, height=10)
    with pdf.open("wb") as output:
        writer.write(output)
    pdf_bytes = pdf.read_bytes()
    pdf_meta = DocumentMetadata(
        documentKey=KEY,
        filename="large.pdf",
        mediaType="application/pdf",
        contentChecksum=hashlib.sha256(pdf_bytes).hexdigest(),
        pipelineHash="b" * 64,
    )
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_document(pdf_bytes, pdf_meta, 20_971_520, 1, 500, 25_000_000)


def test_inspect_document_enforces_byte_limit_boundary() -> None:
    body = b"plain text"
    limit = len(body)
    inspect_document(body, metadata(), limit, 500, 500, 25_000_000)

    oversized = body + b"!"
    oversized_metadata = DocumentMetadata(
        documentKey=KEY,
        filename="policy.txt",
        mediaType="text/plain",
        contentChecksum=hashlib.sha256(oversized).hexdigest(),
        pipelineHash="b" * 64,
    )
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_document(oversized, oversized_metadata, limit, 500, 500, 25_000_000)


def test_office_zip_magic_is_validated_by_package_inspection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    metadata_value, body = valid_fixture(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    monkeypatch.setattr(
        "app.documents.magic.from_buffer", lambda *_args, **_kwargs: "application/zip"
    )

    inspect_document(body, metadata_value, 20_971_520, 500, 500, 25_000_000)


def test_filename_is_opaque_and_preserves_only_the_validated_extension() -> None:
    assert opaque_filename(KEY, "application/pdf") == f"{KEY}.pdf"
    assert opaque_filename(KEY, "text/plain") == f"{KEY}.txt"


@pytest.mark.asyncio
async def test_enqueue_poll_and_delete_translate_the_lightrag_state(tmp_path: Path) -> None:
    rag = AsyncMock()
    rag.workspace = "f" * 64
    rag.doc_status.get_by_id.side_effect = [
        {"status": "pending"},
        {"status": "processed", "chunks_list": ["chunk-1"]},
        None,
    ]
    rag.full_docs.get_by_id.return_value = {"file_path": f"{KEY}.txt"}
    rag.text_chunks.get_by_ids.return_value = [{"content": "plain text"}]
    rag.chunks_vdb.get_by_ids.return_value = [{"id": "chunk-1"}]
    background: set[asyncio.Task[None]] = set()
    service = DocumentService(
        tmp_path, background, AdmissionController(), input_root=tmp_path / "inputs"
    )
    service._enqueue_file = AsyncMock(return_value=(False, "track-1"))

    accepted = await service.enqueue(rag, metadata(), b"plain text")
    await asyncio.gather(*list(background))
    assert accepted.status == "pending"
    assert accepted.documentKey == KEY
    assert list(tmp_path.rglob("*")) != []

    state = await service.status(rag, metadata())
    assert state.status == "processed"
    assert state.failure is None

    deleting = await service.delete(rag, metadata())
    assert deleting.status == "deleting"
    rag.adelete_by_doc_id.assert_awaited_once_with(service.internal_id(KEY, "text/plain"))
    assert (await service.status(rag, metadata())).status == "deleted"


@pytest.mark.asyncio
async def test_parse_timeout_requests_graceful_cancel_and_releases_admission(
    tmp_path: Path,
) -> None:
    release = asyncio.Event()
    rag = AsyncMock()
    rag.workspace = "f" * 64
    rag.apipeline_process_enqueue_documents.side_effect = release.wait
    background: set[asyncio.Task[None]] = set()
    admission = AdmissionController()
    service = DocumentService(
        tmp_path,
        background,
        admission,
        parse_timeout_seconds=0.01,
        input_root=tmp_path / "inputs",
    )
    service._enqueue_file = AsyncMock(return_value=(True, "track-1"))

    async def cancel(_rag: AsyncMock) -> None:
        release.set()

    service._cancel_pipeline = AsyncMock(side_effect=cancel)
    await service.enqueue(rag, metadata(), b"plain text")
    await asyncio.gather(*list(background))
    service._cancel_pipeline.assert_awaited_once_with(rag)
    assert admission.snapshot()["activeIngestions"] == 0
    assert service.processing_failures[(rag.workspace, KEY)] == "PROCESSING_TIMEOUT"


def test_inspect_image_accepts_valid_png() -> None:
    buf = io.BytesIO()
    Image.new("RGB", (100, 100)).save(buf, format="PNG")
    body = buf.getvalue()
    inspect_image(body, "image/png", 25_000_000)


def test_inspect_image_rejects_oversized() -> None:
    buf = io.BytesIO()
    Image.new("RGB", (5001, 5001)).save(buf, format="PNG")
    body = buf.getvalue()
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_image(body, "image/png", 25_000_000)


def test_inspect_office_rejects_blocked_suffix() -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("evil.exe", b"fake")
    body = buf.getvalue()
    with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
        inspect_office(body, next(iter(OFFICE_TYPES)), 10_000, 209_715_200)


def test_inspect_office_rejects_too_many_entries() -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for i in range(15):
            zf.writestr(f"item{i}.xml", b"a")
    body = buf.getvalue()
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_office(body, next(iter(OFFICE_TYPES)), 10, 209_715_200)


def test_opaque_filename_supports_all_media_types() -> None:
    for media_type, ext in {
        "application/pdf": ".pdf",
        "text/plain": ".txt",
        "text/markdown": ".md",
        "text/x-markdown": ".md",
        "text/html": ".html",
        **IMAGE_TYPES,
        **OFFICE_TYPES,
    }.items():
        name = opaque_filename(KEY, media_type)
        assert name.endswith(ext)
        assert name.startswith(KEY)
