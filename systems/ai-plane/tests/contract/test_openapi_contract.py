import json
from pathlib import Path

import yaml

from app.contracts import (
    DocumentStatusResponse,
    DoneEvent,
    ParseManifest,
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


def test_query_model_accepts_bounded_response_instructions() -> None:
    query = QueryRequest.model_validate(
        {
            "query": "aturan",
            "responseInstructions": "Jawab sesuai skill yang aktif.",
        }
    )
    assert query.responseInstructions == "Jawab sesuai skill yang aktif."


def test_openapi_media_types_are_the_complete_approved_set() -> None:
    contract = yaml.safe_load((ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text())
    enum = contract["components"]["schemas"]["DocumentMetadata"]["properties"]["mediaType"]["enum"]
    assert sorted(enum) == sorted(
        [
            "application/pdf",
            "text/plain",
            "text/markdown",
            "text/x-markdown",
            "text/html",
            "image/png",
            "image/jpeg",
            "image/webp",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ]
    )


def test_openapi_derivative_route_is_read_only_pdf() -> None:
    contract = yaml.safe_load((ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text())
    route = contract["paths"]["/v1/workspaces/{workspaceKey}/documents/{documentKey}/derivative"]
    assert list(route.keys()) == ["get"]
    assert route["get"]["responses"]["200"]["content"]["application/pdf"] is not None


def test_openapi_commit_and_embedding_are_immutable() -> None:
    contract = yaml.safe_load((ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text())
    ready = contract["components"]["schemas"]["ReadinessResponse"]["properties"]
    assert ready["lightragCommit"]["const"] == "9a45b64c2ee25b1d806e90db926a8af37480bb16"
    assert ready["embedding"]["properties"]["dimensions"]["const"] == 1024
    assert json.loads((FIXTURES / "document-processed.json").read_text())["apiVersion"] == "1"


def test_openapi_includes_parse_job_paths() -> None:
    contract = yaml.safe_load((ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text())
    parse_paths = [
        "/v1/workspaces/{workspaceKey}/parse-jobs",
        "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}",
        "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/manifest",
        "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/artifacts/{artifactName}",
    ]
    for path in parse_paths:
        assert path in contract["paths"], f"Missing parse path: {path}"


def test_openapi_parse_models_are_closed() -> None:
    contract = yaml.safe_load((ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text())
    assert contract["components"]["schemas"]["ParseManifest"]["additionalProperties"] is False


def test_python_parse_models_accept_fixture() -> None:
    manifest = ParseManifest.model_validate_json((FIXTURES / "parse-completed.json").read_text())
    assert manifest.inputChecksum == "a" * 64
    assert manifest.markdownChecksum == "b" * 64
    assert manifest.artifacts.markdown == "markdown"
