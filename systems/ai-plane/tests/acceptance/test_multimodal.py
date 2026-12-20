from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from app.config import Settings
    from tests.acceptance.conftest import LiveAdapter

pytestmark = [
    pytest.mark.skipif(
        os.getenv("AI_PLANE_INTEGRATION") != "1",
        reason="requires live adapter with AI_PLANE_INTEGRATION=1",
    ),
    pytest.mark.asyncio,
]

FIXTURES_DIR = Path(__file__).parents[1] / "fixtures"

FORMATS = [
    ("multimodal-policy.pdf", "application/pdf"),
    ("multimodal-policy.png", "image/png"),
    (
        "multimodal-policy.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    (
        "multimodal-policy.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    (
        "multimodal-policy.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
]


@pytest.mark.parametrize(("fixture_name", "media_type"), FORMATS)
async def test_supported_format_is_grounded_and_cited(
    live_adapter: LiveAdapter,
    settings: Settings,
    fixture_name: str,
    media_type: str,
) -> None:
    fixture_path = FIXTURES_DIR / fixture_name
    assert fixture_path.exists(), f"Fixture not found: {fixture_path}"
    body = fixture_path.read_bytes()
    workspace = "institution-a-agent-a"
    doc_key = hashlib.sha256(body).hexdigest()
    meta = {
        "documentKey": doc_key,
        "mediaType": media_type,
        "filename": fixture_name,
        "contentChecksum": hashlib.sha256(body).hexdigest(),
        "pipelineHash": settings.pipeline_hash,
    }
    await live_adapter.ingest_document(workspace, meta)
    await live_adapter.wait_processed(workspace, meta, settings)
    events = await live_adapter.query(
        workspace, "Apa nomor kebijakan dan batas nominal yang tercantum?"
    )
    references = events[0].get("references", [])
    returned_keys = {ref.get("documentKey", "") for ref in references}
    assert doc_key in returned_keys, f"document key {doc_key} not in references: {returned_keys}"
    text = "".join(e.get("delta", "") for e in events if e.get("type") == "token")
    assert "GMS-2026-07" in text or "Rp25.000.000" in text, f"Required facts not found in: {text}"
