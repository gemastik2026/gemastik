from __future__ import annotations


def valid_birth_request():
    return {
        "payload": {
            "full_name": "Sari Wijaya",
            "nik": "3507010203040506",
            "birth_date": "2020-01-02",
            "birth_place": "Bojonegoro",
            "father_name": "Budi Wijaya",
            "mother_name": "Rina Wijaya",
        },
        "documents": [
            {"field_key": "birth_statement", "filename": "surat-lahir.pdf", "mime_type": "application/pdf", "size_bytes": 1200},
            {"field_key": "family_card", "filename": "kk.png", "mime_type": "image/png", "size_bytes": 900},
            {"field_key": "parent_id", "filename": "orang-tua.jpg", "mime_type": "image/jpeg", "size_bytes": 800},
        ],
    }


def test_submit_is_idempotent_and_returns_status_token(client, integration_headers):
    request = valid_birth_request()
    headers = {**integration_headers, "Idempotency-Key": "11111111-1111-4111-8111-111111111111"}
    first = client.post("/integration/v1/birth_certificate", headers=headers, json=request)
    second = client.post("/integration/v1/birth_certificate", headers=headers, json=request)

    assert first.status_code == 200
    assert first.json()["status"] == "submitted"
    assert first.json()["ticket_number"].startswith("DKP-")
    assert len(first.json()["verification_code"]) >= 20
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert second.json()["ticket_number"] == first.json()["ticket_number"]


def test_status_requires_matching_verification_code(client, integration_headers):
    request = valid_birth_request()
    headers = {**integration_headers, "Idempotency-Key": "22222222-2222-4222-8222-222222222222"}
    created = client.post("/integration/v1/birth_certificate", headers=headers, json=request).json()

    wrong = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": created["ticket_number"], "verification_code": "wrong"},
    )
    correct = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": created["ticket_number"], "verification_code": created["verification_code"]},
    )

    assert wrong.status_code == 404
    assert correct.status_code == 200
    assert correct.json()["status"] == "submitted"
    assert "nik" not in correct.text


def test_catalog_and_requirements_require_integration_token(client):
    assert client.get("/integration/v1/services").status_code == 401
    assert client.get("/integration/v1/services/birth_certificate/requirements").status_code == 401
    assert client.post("/api/public/applications/birth_certificate", json=valid_birth_request()).status_code == 404
