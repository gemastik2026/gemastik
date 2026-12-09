"""Verify that contracts/ppid-integration-v1.json matches the actual PPID API routes."""

from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.routing import APIRoute

from app.main import app

CONTRACT_PATH = Path(
    os.environ.get(
        "PPID_INTEGRATION_CONTRACT_PATH",
        Path(__file__).resolve().parents[2] / "contracts" / "ppid-integration-v1.json",
    )
)


def _load_contract() -> dict:
    raw = CONTRACT_PATH.read_text()
    return json.loads(raw)


def _get_integration_routes() -> list[APIRoute]:
    """Return all routes belonging to the integration router."""
    out: list[APIRoute] = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if route.path.startswith("/integration"):
            out.append(route)
    return out


def test_contract_has_eight_operations() -> None:
    contract = _load_contract()
    ops = contract["operations"]
    assert len(ops) == 8, f"Expected 8 operations, got {len(ops)}"


def test_contract_operation_paths_and_methods() -> None:
    """Verify the expected operation route signatures."""
    contract = _load_contract()
    ops = {op["operationId"]: op for op in contract["operations"]}

    assert "validateInformationRequest" in ops
    assert ops["validateInformationRequest"]["method"] == "POST"
    assert (
        ops["validateInformationRequest"]["path"] == "/integration/v1/information-requests/validate"
    )

    assert "createInformationRequest" in ops
    assert ops["createInformationRequest"]["method"] == "POST"
    assert ops["createInformationRequest"]["path"] == "/integration/v1/information-requests"
    assert ops["createInformationRequest"]["headers"]["Idempotency-Key"]["required"] is True

    assert "createObjection" in ops
    assert ops["createObjection"]["method"] == "POST"
    assert ops["createObjection"]["path"] == "/integration/v1/objections"
    assert ops["createObjection"]["headers"]["Idempotency-Key"]["required"] is True

    assert "validateObjection" in ops
    assert ops["validateObjection"]["method"] == "POST"
    assert ops["validateObjection"]["path"] == "/integration/v1/objections/validate"

    assert "lookupInformationRequestStatus" in ops
    assert ops["lookupInformationRequestStatus"]["method"] == "POST"
    assert (
        ops["lookupInformationRequestStatus"]["path"]
        == "/integration/v1/information-requests/lookup"
    )

    assert "searchPublicInformation" in ops
    assert ops["searchPublicInformation"]["method"] == "POST"
    assert ops["searchPublicInformation"]["path"] == "/integration/v1/public-information/search"

    assert "getServiceStatistics" in ops
    assert ops["getServiceStatistics"]["method"] == "POST"
    assert ops["getServiceStatistics"]["path"] == "/integration/v1/statistics"

    assert "reconcileInformationRequest" in ops
    assert ops["reconcileInformationRequest"]["method"] == "POST"
    assert (
        ops["reconcileInformationRequest"]["path"]
        == "/integration/v1/information-requests/reconcile"
    )


def test_required_defs_exist() -> None:
    """Check all schema building-blocks are present."""
    contract = _load_contract()
    defs = contract["$defs"]
    required = {
        "draft",
        "objectionDraft",
        "lookup",
        "reconcile",
        "validation",
        "createResult",
        "safeStatus",
        "statusPage",
        "publicInformationSearch",
        "publicInformationSearchResult",
        "serviceStatistics",
    }
    actual = set(defs.keys())
    missing = required - actual
    assert not missing, f"Missing $defs: {missing}"


def test_defs_additional_properties_false() -> None:
    contract = _load_contract()
    objects = {k: v for k, v in contract["$defs"].items() if v.get("type") == "object"}
    for name, obj in objects.items():
        assert obj.get("additionalProperties") is False, (
            f"$defs.{name} must have additionalProperties: false"
        )


def test_operations_match_actual_routes() -> None:
    """Every contract operation must correspond to a real FastAPI route."""
    contract = _load_contract()
    actual_urls: set[tuple[str, str]] = set()
    for route in _get_integration_routes():
        for method in route.methods:
            actual_urls.add((method, route.path))

    for op in contract["operations"]:
        key = (op["method"], op["path"])
        assert key in actual_urls, (
            f"Contract operation {op['operationId']} ({op['method']} {op['path']}) not found in actual routes. Available: {sorted(actual_urls)}"
        )
