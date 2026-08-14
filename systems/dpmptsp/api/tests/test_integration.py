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


def test_officer_can_reject_with_reason(client, integration_headers, officer_headers):
    created = client.post(
        "/integration/v1/research_clearance",
        headers={**integration_headers, "Idempotency-Key": "66666666-6666-4666-8666-666666666666"},
        json=valid_research_request(),
    ).json()
    client.post(
        f"/api/officer/applications/{created['ticket_number']}/decision",
        headers=officer_headers,
        json={"status": "under_review", "reason": "Pemeriksaan awal"},
    )
    rejected = client.post(
        f"/api/officer/applications/{created['ticket_number']}/decision",
        headers=officer_headers,
        json={"status": "rejected", "reason": "Surat pengantar belum ditandatangani"},
    )

    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"


def test_public_portal_can_submit_and_track_without_private_integration_token(client):
    created = client.post(
        "/api/public/applications/research_clearance",
        headers={"Idempotency-Key": "88888888-8888-4888-8888-888888888888"},
        json=valid_research_request(),
    )
    assert created.status_code == 200
    body = created.json()
    tracked = client.post(
        "/api/public/status",
        json={"ticket_number": body["ticket_number"], "verification_code": body["verification_code"]},
    )
    assert tracked.status_code == 200
    assert tracked.json()["ticket_number"] == body["ticket_number"]
    assert "project_title" not in tracked.text
