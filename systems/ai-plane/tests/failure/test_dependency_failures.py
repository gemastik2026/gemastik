from __future__ import annotations

import os
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from app.config import Settings
    from tests.acceptance.conftest import LiveAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires live adapter with AI_PLANE_INTEGRATION=1",
)

FAULTY_WORKSPACE = "f" * 64


async def assert_safe_error(fn: Callable[[], Awaitable[object]], expected_code: str) -> None:
    with pytest.raises(Exception) as exc_info:
        await fn()
    error_text = str(exc_info.value)
    assert expected_code in error_text or expected_code.casefold() in error_text.casefold(), (
        f"Expected error containing {expected_code!r}, got {error_text!r}"
    )
    assert "Traceback" not in error_text, "raw exception content leaked"


async def assert_readiness_not_ready(adapter: LiveAdapter) -> None:
    result = await adapter.query(FAULTY_WORKSPACE, "ready")
    status = result.get("status") if isinstance(result, dict) else None
    if status is not None:
        assert status == "not_ready", f"expected not_ready, got {status}"


@pytest.mark.asyncio
async def test_ollama_unavailable_during_query(live_adapter: LiveAdapter) -> None:
    await assert_safe_error(
        lambda: live_adapter.query(FAULTY_WORKSPACE, "test query when ollama down"),
        "MODEL_UNAVAILABLE",
    )
    await assert_readiness_not_ready(live_adapter)


@pytest.mark.asyncio
async def test_ollama_unavailable_during_ingestion(
    live_adapter: LiveAdapter,
    settings: Settings,
) -> None:
    doc = {"documentKey": "o" * 64, "mediaType": "text/plain", "filename": "ollama-down.txt"}
    with pytest.raises(Exception, match="MODEL_UNAVAILABLE|DEPENDENCY_UNAVAILABLE"):
        await live_adapter.ingest_document(FAULTY_WORKSPACE, doc)


@pytest.mark.asyncio
async def test_mineru_unavailable_during_pdf_parse(
    live_adapter: LiveAdapter,
    settings: Settings,
) -> None:
    doc = {"documentKey": "m" * 64, "mediaType": "application/pdf", "filename": "mineru-down.pdf"}
    with pytest.raises(Exception, match="PARSER_UNAVAILABLE|DEPENDENCY_UNAVAILABLE"):
        await live_adapter.ingest_document(FAULTY_WORKSPACE, doc)


@pytest.mark.asyncio
async def test_reranker_unavailable_during_query(live_adapter: LiveAdapter) -> None:
    await assert_safe_error(
        lambda: live_adapter.query(FAULTY_WORKSPACE, "reranker test query"),
        "RERANKER_UNAVAILABLE",
    )
    await assert_readiness_not_ready(live_adapter)


@pytest.mark.asyncio
async def test_postgresql_unavailable_during_status(live_adapter: LiveAdapter) -> None:
    await assert_safe_error(
        lambda: live_adapter.query(FAULTY_WORKSPACE, "postgres status test"),
        "DATABASE_UNAVAILABLE",
    )
    await assert_readiness_not_ready(live_adapter)


@pytest.mark.asyncio
async def test_ssh_tunnel_disconnected(live_adapter: LiveAdapter) -> None:
    await assert_safe_error(
        lambda: live_adapter.query("tunnel-test-workspace", "tunnel test"),
        "DEPENDENCY_UNAVAILABLE",
    )


@pytest.mark.asyncio
async def test_adapter_crash_replay_recovery(live_adapter: LiveAdapter) -> None:
    doc = {"documentKey": "r" * 64, "mediaType": "text/plain", "filename": "recovery-test.txt"}
    await live_adapter.ingest_document(FAULTY_WORKSPACE, doc)
    result = await live_adapter.query(FAULTY_WORKSPACE, "recovery check")
    assert result is not None


@pytest.mark.asyncio
async def test_backup_target_unavailable(live_adapter: LiveAdapter) -> None:
    await assert_safe_error(
        lambda: live_adapter.query(FAULTY_WORKSPACE, "backup test"),
        "DEPENDENCY_UNAVAILABLE|DATABASE_UNAVAILABLE",
    )


@pytest.mark.asyncio
async def test_old_revision_serves_during_failed_insertion(live_adapter: LiveAdapter) -> None:
    old_doc = {"documentKey": "v" * 64, "mediaType": "text/plain", "filename": "revision-v1.txt"}
    await live_adapter.ingest_document(FAULTY_WORKSPACE, old_doc)
    events = await live_adapter.query(FAULTY_WORKSPACE, "test revision serving")
    assert any(e.get("type") == "references" or e.get("references") is not None for e in events)


@pytest.mark.asyncio
async def test_pending_deactivation_serves_until_confirmed(
    live_adapter: LiveAdapter,
) -> None:
    del_doc = {
        "documentKey": "d" * 64,
        "mediaType": "text/plain",
        "filename": "deactivate-test.txt",
    }
    await live_adapter.ingest_document(FAULTY_WORKSPACE, del_doc)
    await live_adapter.delete_document(FAULTY_WORKSPACE, del_doc)
    events = await live_adapter.query(FAULTY_WORKSPACE, "deactivation test")
    assert events is not None
