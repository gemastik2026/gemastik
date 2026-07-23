from __future__ import annotations

from fastapi.testclient import TestClient


INTEGRATION_TOKEN = "integration-test-token-with-at-least-32-chars"
DRAFT = {
    "nama_lengkap": "Pemohon Integrasi",
    "nik": "1234567890123456",
    "alamat": "Jalan Integrasi Nomor 1",
    "pekerjaan": "Peneliti",
    "no_telpon": "081234567890",
    "email": "integrasi@example.com",
    "rincian_informasi": "Rincian informasi untuk integrasi",
    "tujuan_penggunaan": "Untuk keperluan penelitian lintas instansi",
    "cara_memperoleh": "salinan",
    "cara_mendapatkan_salinan": "email",
}
AUTH = {"Authorization": f"Bearer {INTEGRATION_TOKEN}"}


def _integration_post(client: TestClient, path: str, json: dict, headers: dict | None = None) -> dict:
    merged = {**AUTH}
    if headers:
        merged.update(headers)
    response = client.post(f"/integration/v1{path}", json=json, headers=merged)
    return {"status_code": response.status_code, "json": response.json()}


def test_missing_token_returns_401(client: TestClient) -> None:
    response = client.post(
        "/integration/v1/information-requests/validate",
        json=DRAFT,
    )
    assert response.status_code == 401


def test_wrong_token_returns_401(client: TestClient) -> None:
    response = client.post(
        "/integration/v1/information-requests/validate",
        json=DRAFT,
        headers={"Authorization": "Bearer wrong-token-value-that-is-wrong"},
    )
    assert response.status_code == 401


def test_validate_valid_draft(client: TestClient) -> None:
    result = _integration_post(client, "/information-requests/validate", DRAFT)
    assert result["status_code"] == 200
    assert result["json"]["valid"] is True
    assert result["json"]["missing_fields"] == []


def test_validate_invalid_draft(client: TestClient) -> None:
    bad = {**DRAFT, "email": "bukan-email"}
    result = _integration_post(client, "/information-requests/validate", bad)
    assert result["status_code"] == 200
    assert result["json"]["valid"] is False
    assert "email" in result["json"]["missing_fields"]


def test_lookup_by_ticket_and_nik(client: TestClient) -> None:
    create = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "lookup-test-1"},
    )
    assert create["status_code"] == 201
    ticket = create["json"]["ticket_number"]

    result = _integration_post(
        client,
        "/information-requests/lookup",
        {"ticket_number": ticket, "nik": DRAFT["nik"]},
    )
    assert result["status_code"] == 200
    assert len(result["json"]) == 1
    status_read = result["json"][0]
    assert status_read["ticket_number"] == ticket
    assert status_read["status"] == "pending"
    assert "nik" not in status_read


def test_lookup_by_nik_returns_list(client: TestClient) -> None:
    for i in range(3):
        draft = {**DRAFT, "nik": f"999999999999999{i}", "email": f"multi{i}@example.com"}
        result = _integration_post(
            client,
            "/information-requests",
            draft,
            headers={"Idempotency-Key": f"multi-lookup-{i}"},
        )
        assert result["status_code"] == 201

    result = _integration_post(
        client,
        "/information-requests/lookup",
        {"nik": "9999999999999990"},
    )
    assert result["status_code"] == 200
    assert len(result["json"]) == 1
    assert "nik" not in result["json"][0]


def test_lookup_requires_at_least_one_identifier(client: TestClient) -> None:
    result = _integration_post(client, "/information-requests/lookup", {})
    assert result["status_code"] == 422


def test_create_with_idempotency(client: TestClient) -> None:
    result = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "create-test-key"},
    )
    assert result["status_code"] == 201
    assert result["json"]["status"] == "submitted"
    ticket = result["json"]["ticket_number"]
    assert ticket != ""
    assert "PENDING" not in ticket


def test_idempotency_duplicate_same_hash(client: TestClient) -> None:
    key = "duplicate-same-test"
    first = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": key},
    )
    assert first["status_code"] == 201

    second = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": key},
    )
    assert second["status_code"] == 200
    assert second["json"]["status"] == "duplicate"
    assert second["json"]["ticket_number"] == first["json"]["ticket_number"]


def test_idempotency_conflict_different_hash(client: TestClient) -> None:
    key = "conflict-test-key"
    first = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": key},
    )
    assert first["status_code"] == 201

    different = {**DRAFT, "rincian_informasi": "Informasi yang berbeda sama sekali"}
    second = _integration_post(
        client,
        "/information-requests",
        different,
        headers={"Idempotency-Key": key},
    )
    assert second["status_code"] == 409
    assert second["json"]["detail"] == "IDEMPOTENCY_CONFLICT"


def test_idempotency_key_required_for_create(client: TestClient) -> None:
    response = client.post(
        "/integration/v1/information-requests",
        json=DRAFT,
        headers=AUTH,
    )
    assert response.status_code == 400


def test_reconcile_finds_existing(client: TestClient) -> None:
    key = "reconcile-test-key"
    create = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": key},
    )
    assert create["status_code"] == 201

    result = _integration_post(
        client,
        "/information-requests/reconcile",
        {"idempotency_key": key},
    )
    assert result["status_code"] == 200
    assert result["json"]["ticket_number"] == create["json"]["ticket_number"]
    assert result["json"]["status"] == "pending"


def test_reconcile_unknown_key_returns_404(client: TestClient) -> None:
    result = _integration_post(
        client,
        "/information-requests/reconcile",
        {"idempotency_key": "unknown-key-never-used"},
    )
    assert result["status_code"] == 404
    assert result["json"]["detail"] == "IDEMPOTENCY_NOT_FOUND"


def test_nik_never_in_integration_responses(client: TestClient) -> None:
    key = "no-nik-test"
    create = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": key},
    )
    assert create["status_code"] == 201
    assert "nik" not in create["json"]

    reconcile = _integration_post(
        client,
        "/information-requests/reconcile",
        {"idempotency_key": key},
    )
    assert reconcile["status_code"] == 200
    assert "nik" not in reconcile["json"]
