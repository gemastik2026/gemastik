import asyncio
import hashlib
import os
from pathlib import Path

import pytest

from app.admission import AdmissionController
from app.config import Settings
from app.contracts import DocumentMetadata
from app.documents import DocumentService
from app.instances import WorkspaceCache
from app.models import create_lightrag

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires the isolated AI-plane Compose profile",
)

FIXTURES_DIR = Path(__file__).parents[1] / "fixtures"


@pytest.mark.asyncio
async def test_text_and_pdf_reach_processed_and_delete(tmp_path: Path) -> None:
    settings = Settings()
    cache = WorkspaceCache(
        settings.workspace_cache_limit,
        lambda workspace: create_lightrag(workspace, settings),
    )
    service = DocumentService(
        tmp_path,
        set(),
        AdmissionController(),
        input_root=tmp_path / "inputs",
    )
    fixtures = [
        ("text/plain", (FIXTURES_DIR / "policy-summary.txt").read_bytes()),
        (
            "application/pdf",
            (FIXTURES_DIR / "multimodal-policy.pdf").read_bytes(),
        ),
    ]
    for index, (media_type, body) in enumerate(fixtures):
        key = hashlib.sha256(f"doc:{index}".encode()).hexdigest()
        meta = DocumentMetadata(
            documentKey=key,
            filename=f"source-{index}",
            mediaType=media_type,
            contentChecksum=hashlib.sha256(body).hexdigest(),
            pipelineHash=settings.pipeline_hash,
        )
        async with cache.acquire("f" * 64) as rag:
            await service.enqueue(rag, meta, body)
            async with asyncio.timeout(settings.parse_timeout_seconds):
                while (await service.status(rag, meta)).status not in {"processed", "failed"}:
                    await asyncio.sleep(1)
            assert (await service.status(rag, meta)).status == "processed"
            await service.delete(rag, meta)
            assert (await service.status(rag, meta)).status == "deleted"


@pytest.mark.asyncio
async def test_docx_format_pipeline(tmp_path: Path) -> None:
    settings = Settings()
    cache = WorkspaceCache(
        settings.workspace_cache_limit,
        lambda workspace: create_lightrag(workspace, settings),
    )
    service = DocumentService(
        tmp_path,
        set(),
        AdmissionController(),
        input_root=tmp_path / "inputs",
    )
    body = (FIXTURES_DIR / "multimodal-policy.docx").read_bytes()
    key = hashlib.sha256(b"docx").hexdigest()
    meta = DocumentMetadata(
        documentKey=key,
        filename="policy.docx",
        mediaType="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        contentChecksum=hashlib.sha256(body).hexdigest(),
        pipelineHash=settings.pipeline_hash,
    )
    async with cache.acquire("f" * 64) as rag:
        await service.enqueue(rag, meta, body)
        async with asyncio.timeout(settings.parse_timeout_seconds):
            while (await service.status(rag, meta)).status not in {"processed", "failed"}:
                await asyncio.sleep(1)
        assert (await service.status(rag, meta)).status == "processed"
        await service.delete(rag, meta)
        assert (await service.status(rag, meta)).status == "deleted"
