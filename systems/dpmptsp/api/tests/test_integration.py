from __future__ import annotations


def valid_research_request():
    return {
        "payload": {
            "applicant_name": "Kampus Bojonegoro",
            "applicant_type": "organization",
            "project_title": "Pemetaan UMKM Desa",
            "location": "Kabupaten Bojonegoro",
            "start_date": "2026-09-01",
            "end_date": "2026-11-30",
        },
        "documents": [
            {"field_key": "research_letter", "filename": "surat-penelitian.pdf", "mime_type": "application/pdf", "size_bytes": 1200},
            {"field_key": "proposal", "filename": "proposal.pdf", "mime_type": "application/pdf", "size_bytes": 1400},
        ],
    }


def test_submit_is_idempotent_and_returns_dpm_ticket(client, integration_headers):
    request = valid_research_request()
    headers = {**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444444"}
    first = client.post("/integration/v1/research_clearance", headers=headers, json=request)
    second = client.post("/integration/v1/research_clearance", headers=headers, json=request)

    assert first.status_code == 200
    assert first.json()["status"] == "submitted"
    assert first.json()["ticket_number"].startswith("DPM-")
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert second.json()["ticket_number"] == first.json()["ticket_number"]


def test_status_lookup_masks_private_payload(client, integration_headers):
    created = client.post(
        "/integration/v1/research_clearance",
        headers={**integration_headers, "Idempotency-Key": "55555555-5555-4555-8555-555555555555"},
        json=valid_research_request(),
    ).json()

    response = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": created["ticket_number"], "verification_code": created["verification_code"]},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "submitted"
    assert "project_title" not in response.text


def test_catalog_and_requirements_require_integration_token(client):
    assert client.get("/integration/v1/services").status_code == 401
    assert client.get("/integration/v1/services/research_clearance/requirements").status_code == 401
    assert client.post("/api/public/applications/research_clearance", json=valid_research_request()).status_code == 404
