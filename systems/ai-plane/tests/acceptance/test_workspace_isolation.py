from __future__ import annotations

import os
import uuid
from collections.abc import AsyncIterator, Callable
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tests.acceptance.conftest import LiveAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires live adapter with AI_PLANE_INTEGRATION=1",
)

CANARY_WORKSPACES = [
    "institution-a-agent-a",
    "institution-b-agent-b",
    "institution-a-agent-c",
    "institution-a-agent-b",
]

CANARY_DOCUMENTS = {
    "institution-a-agent-a": [
        {
            "documentKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "content": "CANARY_A_SECRET: kebijakan institusi A agen A",
        },
        {
            "documentKey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            "content": "CANARY_A_REV_1: revisi pertama",
        },
    ],
    "institution-b-agent-b": [
        {
            "documentKey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "content": "CANARY_B_SECRET: kebijakan institusi B agen B",
        },
    ],
    "institution-a-agent-c": [
        {
            "documentKey": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "content": "CANARY_AC_SECRET: kebijakan institusi A agen C",
        },
    ],
    "institution-a-agent-b": [
        {
            "documentKey": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            "content": "CANARY_AB_SECRET: kebijakan institusi A agen B",
        },
    ],
}


@pytest.fixture
async def live_adapter(
    adapter_factory: Callable[[str | None], LiveAdapter],
) -> AsyncIterator[LiveAdapter]:
    adapter = adapter_factory("workspace-isolation")
    try:
        yield adapter
    finally:
        await adapter.cleanup()


@pytest.mark.asyncio
async def test_zero_cross_workspace_references(live_adapter: LiveAdapter) -> None:
    for src_workspace in CANARY_WORKSPACES:
        src_docs = CANARY_DOCUMENTS[src_workspace]
        for doc in src_docs:
            await live_adapter.ingest_document(src_workspace, doc)
            await live_adapter.wait_processed(src_workspace, doc)

    for target_workspace in CANARY_WORKSPACES:
        foreign_keys = set()
        foreign_texts = []
        for src_workspace in CANARY_WORKSPACES:
            if src_workspace == target_workspace:
                continue
            for doc in CANARY_DOCUMENTS[src_workspace]:
                foreign_keys.add(doc["documentKey"])
                foreign_texts.append(doc["content"])

        for src_doc in CANARY_DOCUMENTS[target_workspace]:
            events = await live_adapter.query(target_workspace, src_doc["content"].split(":")[1])
            assert events
            for event in events:
                for ref in event.get("references", []):
                    assert ref.get("documentKey") not in foreign_keys, (
                        f"{target_workspace} leaked key {ref['documentKey']} from foreign workspace"
                    )
            text = "".join(e.get("delta", "") for e in events if e.get("type") == "token")
            for foreign_text in foreign_texts:
                if foreign_text in text:
                    pytest.fail(f"{target_workspace} leaked text {foreign_text!r}")
                assert foreign_text.split(":")[0] not in text


@pytest.mark.asyncio
async def test_successive_revisions_isolated(live_adapter: LiveAdapter) -> None:
    workspace = "institution-a-agent-a"
    old_doc = {
        "documentKey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        "content": "CANARY_A_REV_1: revisi pertama — batas layanan 14 hari",
    }
    new_doc = {
        "documentKey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        "content": "CANARY_A_REV_2: revisi kedua — batas layanan 30 hari",
    }
    await live_adapter.ingest_document(workspace, old_doc)
    await live_adapter.wait_processed(workspace, old_doc)
    previous = await live_adapter.query(workspace, "Berapa batas layanan revisi pertama?")
    previous_text = "".join(
        event.get("delta", "") for event in previous if event.get("type") == "token"
    )
    assert "14 hari" in previous_text
    await live_adapter.delete_document(workspace, old_doc)
    await live_adapter.ingest_document(workspace, new_doc)
    await live_adapter.wait_processed(workspace, new_doc)
    events = await live_adapter.query(workspace, "Berapa batas layanan revisi terbaru?")
    text = "".join(e.get("delta", "") for e in events if e.get("type") == "token")
    assert "30 hari" in text
    assert "14 hari" not in text
    assert "CANARY_A_REV_1" not in text


@pytest.mark.asyncio
async def test_forged_header_rejected(live_adapter: LiveAdapter) -> None:
    with pytest.raises(Exception, match="UNAUTHORIZED|SIGNATURE_INVALID"):
        await live_adapter.query("institution-a-agent-a", "test query", forge_signature=True)


@pytest.mark.asyncio
async def test_valid_signature_wrong_workspace_rejected(live_adapter: LiveAdapter) -> None:
    with pytest.raises(Exception, match="WORKSPACE_MISMATCH|UNAUTHORIZED"):
        await live_adapter.query(
            "institution-a-agent-a",
            "CANARY_B_SECRET",
            signed_workspace="institution-b-agent-b",
        )


@pytest.mark.asyncio
async def test_replayed_nonce_rejected(live_adapter: LiveAdapter) -> None:
    nonce = str(uuid.uuid4())
    await live_adapter.query("institution-a-agent-a", "Apa isi kebijakan?", nonce=nonce)
    with pytest.raises(Exception, match="NONCE_REPLAY|IDEMPOTENCY"):
        await live_adapter.query("institution-a-agent-a", "Apa isi kebijakan?", nonce=nonce)


@pytest.mark.asyncio
async def test_reused_idempotency_changed_body_rejected(live_adapter: LiveAdapter) -> None:
    doc = CANARY_DOCUMENTS["institution-a-agent-a"][0]
    await live_adapter.ingest_document("institution-a-agent-a", doc)
    await live_adapter.wait_processed("institution-a-agent-a", doc)
    changed_doc = {**doc, "content": doc["content"] + " MODIFIED"}
    with pytest.raises(Exception, match="IDEMPOTENCY_CONFLICT|INVALID_DOCUMENT"):
        await live_adapter.ingest_document("institution-a-agent-a", changed_doc)


@pytest.mark.asyncio
async def test_invalid_reference_among_valid_rejected(live_adapter: LiveAdapter) -> None:
    with pytest.raises(Exception, match="INVALID|REJECTED|FAILED"):
        await live_adapter.query(
            "institution-a-agent-a",
            "test with invalid reference",
            extra_payload={
                "references": [
                    {"referenceId": "1", "documentKey": "a" * 64},
                    {"referenceId": "2", "documentKey": "invalid-reference"},
                ]
            },
        )
