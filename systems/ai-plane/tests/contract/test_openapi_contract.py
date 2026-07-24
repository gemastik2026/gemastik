import json
from pathlib import Path

import yaml

from app.contracts import (
    DocumentStatusResponse,
    DoneEvent,
    QueryRequest,
    ReferenceEvent,
    TokenEvent,
)

ROOT = Path(__file__).resolve().parents[4]
FIXTURES = ROOT / "contracts" / "fixtures" / "lightrag-adapter-v1"


def test_python_models_accept_shared_fixtures() -> None:
    status = DocumentStatusResponse.model_validate_json(
        (FIXTURES / "document-processed.json").read_text()
    )
    assert status.status == "processed"

    lines = (FIXTURES / "query-stream.ndjson").read_text().strip().splitlines()
    ReferenceEvent.model_validate_json(lines[0])
    TokenEvent.model_validate_json(lines[1])
    DoneEvent.model_validate_json(lines[-1])


def test_query_model_rejects_browser_mode_and_filter() -> None:
    try:
        QueryRequest.model_validate({"query": "aturan", "mode": "global", "filter": {}})
    except ValueError:
        pass
    else:
        raise AssertionError("mode/filter must be rejected")


def test_openapi_commit_and_embedding_are_immutable() -> None:
    contract = yaml.safe_load(
        (ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text()
    )
    ready = contract["components"]["schemas"]["ReadinessResponse"]["properties"]
    assert ready["lightragCommit"]["const"] == "950161873b5b6f133cc9c2913a0fd0e61120c207"
    assert ready["embedding"]["properties"]["dimensions"]["const"] == 1024
    assert json.loads((FIXTURES / "document-processed.json").read_text())["apiVersion"] == "1"
