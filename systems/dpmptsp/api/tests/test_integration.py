from __future__ import annotations

import base64
import hashlib
from pathlib import Path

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


def request_with_document_content():
    request = valid_research_request()
    raw_by_filename = {}
    for index, document in enumerate(request["documents"]):
        raw = f"synthetic-dpmptsp-document-{index}".encode()
        raw_by_filename[document["filename"]] = raw
        document.update(size_bytes=len(raw), data=base64.b64encode(raw).decode(), sha256=hashlib.sha256(raw).hexdigest())
    return request, raw_by_filename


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


def test_submit_persists_document_bytes_and_rejects_checksum_mismatch(client, integration_headers):
    request, raw_by_filename = request_with_document_content()
    headers = {**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444445"}

    submitted = client.post("/integration/v1/research_clearance", headers=headers, json=request)

    assert submitted.status_code == 200
    files = [path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()]
    assert len(files) == len(raw_by_filename)
    assert sorted(path.read_bytes() for path in files) == sorted(raw_by_filename.values())

    invalid_request, _ = request_with_document_content()
    invalid_request["documents"][0]["sha256"] = "0" * 64
    rejected = client.post(
        "/integration/v1/research_clearance",
        headers={**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444446"},
        json=invalid_request,
    )

    assert rejected.status_code == 422


def test_duplicate_submit_does_not_write_document_bytes_twice(client, integration_headers):
    request, _ = request_with_document_content()
    headers = {**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444447"}

    first = client.post("/integration/v1/research_clearance", headers=headers, json=request)
    first_files = [path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()]
    second = client.post("/integration/v1/research_clearance", headers=headers, json=request)
    second_files = [path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()]

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert len(second_files) == len(first_files)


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
