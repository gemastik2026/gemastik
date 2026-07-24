import hashlib
import os
from pathlib import Path

import pytest

from app.config import Settings

pytestmark = [
    pytest.mark.skipif(
        os.getenv("AI_PLANE_INTEGRATION") != "1",
        reason="requires live adapter with AI_PLANE_INTEGRATION=1",
    ),
    pytest.mark.asyncio,
]

PDF_FIXTURE = Path(__file__).parents[2] / "fixtures" / "multimodal-policy.pdf"
assert PDF_FIXTURE.exists(), f"PDF fixture not found at {PDF_FIXTURE}"


def _fixture_content():
    return PDF_FIXTURE.read_bytes()


async def test_multimodal_facts_in_references_and_answer(live_adapter, settings):
    workspace = "institution-a-agent-a"
    body = _fixture_content()
    doc_key = hashlib.sha256(body).hexdigest()
    meta = {
        "documentKey": doc_key,
        "mediaType": "application/pdf",
        "filename": "multimodal-policy.pdf",
        "contentChecksum": hashlib.sha256(body).hexdigest(),
        "pipelineHash": settings.pipeline_hash,
    }
    await live_adapter.ingest_document(workspace, meta)
    await live_adapter.wait_processed(workspace, meta, settings)

    events = await live_adapter.query(workspace, "Apa isi lengkap kebijakan?")
    references = events[0].get("references", [])
    text = "".join(
        e.get("delta", "")
        for e in events
        if e.get("type") == "token"
    )
    returned_keys = {ref.get("documentKey", "") for ref in references}
    assert doc_key in returned_keys, (
        f"multimodal document key {doc_key} not in references: {returned_keys}"
    )
    required_facts = ["30 hari", "Applicant", "Verifier", "Decision", "base", "surcharge"]
    for fact in required_facts:
        assert fact.casefold() in text.casefold(), (
            f"Required fact {fact!r} not found in answer text"
        )


async def test_mineru_parser_profile(live_adapter, settings):
    readiness = await live_adapter.query("institution-a-agent-a", "ready")
    assert readiness is not None
    assert settings.parser_rules == "pdf:mineru-iteP,*:legacy-R", (
        f"Expected parser rule pdf:mineru-iteP, got {settings.parser_rules}"
    )
