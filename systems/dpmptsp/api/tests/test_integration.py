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
            {
                "field_key": "research_letter",
                "filename": "surat-penelitian.pdf",
                "mime_type": "application/pdf",
                "size_bytes": 1200,
            },
            {
                "field_key": "proposal",
                "filename": "proposal.pdf",
                "mime_type": "application/pdf",
                "size_bytes": 1400,
            },
        ],
    }


def valid_health_worker_request():
    return {
        "payload": {
            "applicant_name": "Budi Santoso",
            "nik": "3507010203040506",
            "profession": "nurse",
            "facility_name": "Klinik Sehat Bojonegoro",
            "service_address": "Jl. Panglima Sudirman No. 1",
        },
        "documents": [
            {
                "field_key": "identity",
                "filename": "ktp.pdf",
                "mime_type": "application/pdf",
                "size_bytes": 1200,
            },
            {
                "field_key": "diploma",
                "filename": "ijazah.pdf",
                "mime_type": "application/pdf",
                "size_bytes": 1400,
            },
            {
                "field_key": "practice_recommendation",
                "filename": "rekomendasi.pdf",
                "mime_type": "application/pdf",
                "size_bytes": 1300,
            },
        ],
    }


def request_with_document_content():
    request = valid_research_request()
    raw_by_filename = {}
    for index, document in enumerate(request["documents"]):
        raw = f"synthetic-dpmptsp-document-{index}".encode()
        raw_by_filename[document["filename"]] = raw
        document.update(
            size_bytes=len(raw),
            data=base64.b64encode(raw).decode(),
            sha256=hashlib.sha256(raw).hexdigest(),
        )
    return request, raw_by_filename


def test_submit_is_idempotent_without_verification_code(client, integration_headers):
    request = valid_research_request()
    headers = {**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444444"}
    first = client.post("/integration/v1/research_clearance", headers=headers, json=request)
    second = client.post("/integration/v1/research_clearance", headers=headers, json=request)

    assert first.status_code == 200
    assert first.json()["status"] == "submitted"
    assert first.json()["ticket_number"].startswith("DPM-")
    assert "verification_code" not in first.json()
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert second.json()["ticket_number"] == first.json()["ticket_number"]


def test_submit_persists_document_bytes_and_rejects_checksum_mismatch(client, integration_headers):
    request, raw_by_filename = request_with_document_content()
    headers = {**integration_headers, "Idempotency-Key": "44444444-4444-4444-8444-444444444445"}

    submitted = client.post("/integration/v1/research_clearance", headers=headers, json=request)

    assert submitted.status_code == 200
    files = [
        path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()
    ]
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
    first_files = [
        path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()
    ]
    second = client.post("/integration/v1/research_clearance", headers=headers, json=request)
    second_files = [
        path for path in Path(client.app.state.document_storage_dir).rglob("*") if path.is_file()
    ]

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert len(second_files) == len(first_files)


def test_status_by_ticket_returns_page_and_masks_private_payload(client, integration_headers):
    created = client.post(
        "/integration/v1/research_clearance",
        headers={**integration_headers, "Idempotency-Key": "55555555-5555-4555-8555-555555555555"},
        json=valid_research_request(),
    ).json()

    response = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": created["ticket_number"]},
    )

    assert response.status_code == 200
    assert response.json()["page"] == 1
    assert response.json()["page_size"] == 1
    assert response.json()["total_items"] == 1
    assert response.json()["items"][0]["status"] == "submitted"
    assert "project_title" not in response.text


def test_status_by_nik_is_available_only_for_stored_nik_history(client, integration_headers):
    tickets = []
    for index in range(6):
        request = valid_health_worker_request()
        request["payload"]["applicant_name"] = f"Nakes {index}"
        result = client.post(
            "/integration/v1/health_worker_permit",
            headers={**integration_headers, "Idempotency-Key": f"health-history-{index:02d}"},
            json=request,
        )
        assert result.status_code == 200
        tickets.append(result.json()["ticket_number"])

    first_page = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"nik": "3507010203040506", "page": 1, "page_size": 3},
    )
    second_page = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"nik": "3507010203040506", "page": 2, "page_size": 3},
    )

    assert first_page.status_code == 200
    assert first_page.json()["total_items"] == 6
    assert first_page.json()["total_pages"] == 2
    assert [item["ticket_number"] for item in first_page.json()["items"]] == tickets[-1:-4:-1]
    assert [item["ticket_number"] for item in second_page.json()["items"]] == tickets[-4::-1]
    assert all("nik" not in item for item in first_page.json()["items"])

    research = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"nik": "3507010203040506"},
    )
    assert research.status_code == 200


def test_status_requires_exactly_one_identifier_and_rejects_verification_code(
    client, integration_headers
):
    both = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": "DPM-UNKNOWN", "nik": "3507010203040506"},
    )
    legacy = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": "DPM-UNKNOWN", "verification_code": "legacy"},
    )
    assert both.status_code == 422
    assert legacy.status_code == 422


def test_catalog_and_requirements_require_integration_token(client):
    assert client.get("/integration/v1/services").status_code == 401
    assert client.get("/integration/v1/services/research_clearance/requirements").status_code == 401
    assert (
        client.post(
            "/api/public/applications/research_clearance", json=valid_research_request()
        ).status_code
        == 404
    )
