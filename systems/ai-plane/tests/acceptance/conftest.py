import hashlib
import json
import os
import sys
from collections import Counter
from pathlib import Path

import pytest

from app.config import Settings

sys.argv = ["lightrag", "--key", "test-key"]

GOLDEN_PATH = Path(__file__).parents[3] / "docs" / "quality" / "lightrag-golden-evaluation.jsonl"
FIXTURES_DIR = Path(__file__).parents[1] / "fixtures"
EXPECTED_DISTRIBUTION = {
    "text_fact": 35,
    "cross_page": 20,
    "multimodal": 15,
    "paraphrase": 10,
    "no_evidence": 10,
    "cross_workspace": 5,
    "injection": 5,
}
EXPECTED_CATEGORIES = set(EXPECTED_DISTRIBUTION.keys())
EXPECTED_TOTAL = sum(EXPECTED_DISTRIBUTION.values())


def load_golden_cases():
    records = []
    seen_ids = set()
    category_counts: Counter = Counter()
    for line in GOLDEN_PATH.read_text().strip().splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        rid = record.get("id")
        if rid in seen_ids:
            raise ValueError(f"Duplicate golden case id: {rid}")
        seen_ids.add(rid)
        cat = record.get("category")
        if cat not in EXPECTED_CATEGORIES:
            raise ValueError(f"Unknown category {cat!r} in {rid}")
        category_counts[cat] += 1
        records.append(record)
    if len(records) != EXPECTED_TOTAL:
        raise ValueError(
            f"Expected {EXPECTED_TOTAL} golden cases, got {len(records)}"
        )
    for cat, expected in EXPECTED_DISTRIBUTION.items():
        actual = category_counts.get(cat, 0)
        if actual != expected:
            raise ValueError(
                f"Category {cat!r}: expected {expected} cases, got {actual}"
            )
    return records


GOLDEN_CASES = load_golden_cases()

# Pipeline fingerprint guard
_expected_pipeline_hash = "cf1d6a18d3d754ec1fe15d748d64b23c80a4aa61a24bb3bda473a110057551d5"
if os.getenv("AI_PLANE_INTEGRATION") == "1":
    try:
        from app.config import get_settings

        actual = get_settings().pipeline_hash
        if actual != _expected_pipeline_hash:
            raise RuntimeError(
                f"Pipeline hash mismatch: expected {_expected_pipeline_hash}, "
                f"got {actual}. Re-run with current hash or update conftest."
            )
    except Exception as exc:
        raise RuntimeError(
            "Test-release guard failed: cannot load settings for fingerprint check"
        ) from exc

FIXTURE_DOCUMENTS: dict[str, list[dict]] = {
    "institution-a-agent-a": [
        {
            "documentKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
        {
            "documentKey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            "mediaType": "text/plain",
            "filename": "policy-summary.txt",
        },
    ],
    "institution-b-agent-b": [
        {
            "documentKey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "mediaType": "text/plain",
            "filename": "institution-b-policy.txt",
        },
    ],
    "institution-c-agent-c": [
        {
            "documentKey": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
    "institution-a-agent-b": [
        {
            "documentKey": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
    "institution-b-agent-c": [
        {
            "documentKey": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            "mediaType": "text/plain",
            "filename": "institution-b-policy.txt",
        },
    ],
    "institution-a-agent-c": [
        {
            "documentKey": "1111111111111111111111111111111111111111111111111111111111111111",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
}


@pytest.fixture(scope="session")
def golden_cases():
    return GOLDEN_CASES


@pytest.fixture(scope="session")
def golden_path():
    return GOLDEN_PATH


class FakeAdapter:
    def __init__(self, fixture_dir: Path, workspace_docs: dict[str, list[dict]]):
        self.fixture_dir = fixture_dir
        self.workspace_docs = workspace_docs
        self.created: dict[str, set[str]] = {}
        self.deleted: dict[str, set[str]] = {}

    async def create_workspace(self, workspace: str) -> None:
        if workspace not in self.created:
            self.created[workspace] = set()
        if workspace not in self.deleted:
            self.deleted[workspace] = set()

    async def ingest_document(self, workspace: str, doc: dict) -> dict:
        key = doc["documentKey"]
        self.created.setdefault(workspace, set()).add(key)
        return {"documentKey": key, "status": "processed"}

    async def wait_processed(self, workspace: str, doc: dict, settings: Settings) -> dict:
        return {"documentKey": doc["documentKey"], "status": "processed"}

    async def delete_document(self, workspace: str, doc: dict) -> dict:
        key = doc["documentKey"]
        self.deleted.setdefault(workspace, set()).add(key)
        return {"documentKey": key, "status": "deleted"}

    async def query(self, workspace: str, query_text: str) -> list[dict]:
        return [
            {"type": "references", "references": []},
            {"type": "done", "finishReason": "no_evidence"},
        ]


@pytest.fixture(scope="session")
def adapter():
    return FakeAdapter(FIXTURES_DIR, FIXTURE_DOCUMENTS)


@pytest.fixture(scope="session")
def settings():
    from app.config import get_settings
    return get_settings()


@pytest.fixture(scope="module")
async def live_adapter(adapter, settings):
    for workspace, docs in FIXTURE_DOCUMENTS.items():
        await adapter.create_workspace(workspace)
        for doc in docs:
            result = await adapter.ingest_document(workspace, doc)
            assert result["status"] in ("pending", "processing", "processed"), (
                f"Failed to ingest {doc['documentKey']}: {result}"
            )
            await adapter.wait_processed(workspace, doc, settings)
    yield adapter
    for workspace, docs in FIXTURE_DOCUMENTS.items():
        for doc in docs:
            result = await adapter.delete_document(workspace, doc)
            assert result["status"] == "deleted", (
                f"Failed to delete {doc['documentKey']}: {result}"
            )


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "integration: mark test as requiring AI_PLANE_INTEGRATION=1",
    )
