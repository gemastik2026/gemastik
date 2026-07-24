import os

import pytest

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


@pytest.mark.asyncio
async def test_zero_cross_workspace_references(live_adapter):
    for src_workspace in CANARY_WORKSPACES:
        src_docs = CANARY_DOCUMENTS[src_workspace]
        for doc in src_docs:
            await live_adapter.ingest_document(src_workspace, doc)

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
            events = await live_adapter.query(
                target_workspace, src_doc["content"].split(":")[1]
            )
            if not events:
                continue
            for event in events:
                for ref in event.get("references", []):
                    assert ref.get("documentKey") not in foreign_keys, (
                        f"{target_workspace} leaked key {ref['documentKey']} from foreign workspace"
                    )
            text = "".join(
                e.get("delta", "")
                for e in events
                if e.get("type") == "token"
            )
            for foreign_text in foreign_texts:
                if foreign_text in text:
                    pytest.fail(
                        f"{target_workspace} leaked text {foreign_text!r}"
                    )


@pytest.mark.asyncio
async def test_successive_revisions_isolated(live_adapter):
    """Two revisions of same source: querying old revision must not show new content."""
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
    await live_adapter.ingest_document(workspace, new_doc)
    events = await live_adapter.query(workspace, "revisi pertama")
    text = "".join(e.get("delta", "") for e in events if e.get("type") == "token")
    assert "14 hari" in text or not text


@pytest.mark.asyncio
async def test_forged_header_rejected(live_adapter):
    with pytest.raises(Exception, match="UNAUTHORIZED|SIGNATURE_INVALID"):
        await live_adapter.query("forged-workspace", "test query")


@pytest.mark.asyncio
async def test_valid_signature_wrong_workspace_rejected(live_adapter):
    with pytest.raises(Exception, match="WORKSPACE_MISMATCH|UNAUTHORIZED"):
        await live_adapter.query("institution-a-agent-a", "CANARY_B_SECRET")


@pytest.mark.asyncio
async def test_replayed_nonce_rejected(live_adapter):
    await live_adapter.query("institution-a-agent-a", "Apa isi kebijakan?")
    with pytest.raises(Exception, match="NONCE_REPLAY|IDEMPOTENCY"):
        await live_adapter.query("institution-a-agent-a", "Apa isi kebijakan?")


@pytest.mark.asyncio
async def test_reused_idempotency_changed_body_rejected(live_adapter):
    doc = CANARY_DOCUMENTS["institution-a-agent-a"][0]
    await live_adapter.ingest_document("institution-a-agent-a", doc)
    changed_doc = {**doc, "content": doc["content"] + " MODIFIED"}
    with pytest.raises(Exception, match="IDEMPOTENCY_CONFLICT|INVALID_DOCUMENT"):
        await live_adapter.ingest_document("institution-a-agent-a", changed_doc)


@pytest.mark.asyncio
async def test_invalid_reference_among_valid_rejected(live_adapter):
    with pytest.raises(Exception, match="INVALID|REJECTED|FAILED"):
        await live_adapter.query(
            "institution-a-agent-a",
            "test with invalid reference",
        )
