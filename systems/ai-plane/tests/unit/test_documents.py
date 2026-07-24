import asyncio
import hashlib
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from pypdf import PdfWriter

from app.admission import AdmissionController
from app.contracts import DocumentMetadata
from app.documents import (
    DocumentError,
    DocumentService,
    inspect_document,
    opaque_filename,
)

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
    background: set = set()
    service = DocumentService(tmp_path, background, AdmissionController())
    service._enqueue_file = AsyncMock(return_value=(False, "track-1"))

    accepted = await service.enqueue(rag, metadata(), b"plain text")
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
    background: set[asyncio.Task] = set()
    admission = AdmissionController()
    service = DocumentService(
        tmp_path,
        background,
        admission,
        parse_timeout_seconds=0.01,
    )
    service._enqueue_file = AsyncMock(return_value=(True, "track-1"))

    async def cancel(_rag) -> None:
        release.set()

    service._cancel_pipeline = AsyncMock(side_effect=cancel)
    await service.enqueue(rag, metadata(), b"plain text")
    await asyncio.gather(*list(background))
    service._cancel_pipeline.assert_awaited_once_with(rag)
    assert admission.snapshot()["activeIngestions"] == 0
    assert service.processing_failures[(rag.workspace, KEY)] == "PROCESSING_TIMEOUT"
