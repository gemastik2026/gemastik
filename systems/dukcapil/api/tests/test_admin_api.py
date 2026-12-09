from __future__ import annotations

from .test_integration import request_with_document_content, valid_birth_request


def login(client):
    response = client.post(
        "/api/auth/login",
        headers={"Origin": "http://testserver"},
        json={"username": "admin-test", "password": "password-test-123"},
    )
    assert response.status_code == 200
    return response.json()


def create_application(client, integration_headers, key="admin-dukcapil-1", request=None):
    return client.post(
        "/integration/v1/birth_certificate",
        headers={**integration_headers, "Idempotency-Key": key},
        json=request or valid_birth_request(),
    ).json()


def test_admin_routes_require_cookie_and_public_boundaries_are_404(client, integration_headers):
    assert client.get("/api/admin/dashboard/summary").status_code == 401
    assert client.get("/api/services").status_code == 404
    assert client.get("/api/services/birth_certificate/requirements").status_code == 404
    assert client.post("/api/public/status", json={}).status_code == 404
    assert (
        client.get(
            "/api/officer/applications", headers={"X-Officer-Token": "officer-secret"}
        ).status_code
        == 404
    )
    assert client.get("/integration/v1/services", headers=integration_headers).status_code == 200


def test_admin_summary_list_detail_and_masking(client, integration_headers):
    created = create_application(client, integration_headers)
    admin = login(client)

    summary = client.get("/api/admin/dashboard/summary")
    assert summary.status_code == 200
    assert summary.json() == {
        "total": 1,
        "queued": 1,
        "under_review": 0,
        "approved": 0,
        "rejected": 0,
    }

    listing = client.get(
        "/api/admin/applications",
        params={"service_code": "birth_certificate", "search": created["ticket_number"]},
    )
    assert listing.status_code == 200
    assert listing.json()["total"] == 1
    item = listing.json()["items"][0]
    assert item["ticket_number"] == created["ticket_number"]
    assert item["applicant"] == "S***"
    assert "payload" not in item

    detail = client.get(f"/api/admin/applications/{created['ticket_number']}")
    assert detail.status_code == 200
    assert detail.json()["payload"]["nik"] == "3507010203040506"
    assert detail.json()["documents"][0]["filename"] == "surat-lahir.pdf"
    assert "url" not in detail.text
    assert detail.json()["admin_context"]["username"] == admin["username"]


def test_admin_decision_records_actor_and_rejects_stale_transition(client, integration_headers):
    created = create_application(client, integration_headers, "admin-dukcapil-2")
    admin = login(client)
    review = client.post(
        f"/api/admin/applications/{created['ticket_number']}/decision",
        headers={"Origin": "http://testserver"},
        json={"status": "under_review", "reason": "Berkas sedang diperiksa"},
    )
    assert review.status_code == 200
    assert review.json()["events"][-1]["actor_admin_id"] == admin["id"]
    rejected = client.post(
        f"/api/admin/applications/{created['ticket_number']}/decision",
        headers={"Origin": "http://testserver"},
        json={"status": "rejected", "reason": "Berkas belum lengkap"},
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    stale = client.post(
        f"/api/admin/applications/{created['ticket_number']}/decision",
        headers={"Origin": "http://testserver"},
        json={"status": "approved", "reason": "Tidak boleh berubah"},
    )
    assert stale.status_code == 409


def test_admin_decision_requires_reason_and_trusted_origin(client, integration_headers):
    created = create_application(client, integration_headers, "admin-dukcapil-3")
    login(client)
    empty = client.post(
        f"/api/admin/applications/{created['ticket_number']}/decision",
        headers={"Origin": "http://testserver"},
        json={"status": "under_review", "reason": "  "},
    )
    assert empty.status_code == 422
    foreign = client.post(
        f"/api/admin/applications/{created['ticket_number']}/decision",
        headers={"Origin": "https://evil.example"},
        json={"status": "under_review", "reason": "Berkas diperiksa"},
    )
    assert foreign.status_code == 403


def test_admin_can_download_stored_document_but_not_without_session(client, integration_headers):
    request, raw_by_filename = request_with_document_content()
    created = create_application(client, integration_headers, "admin-dukcapil-download", request)
    document_filename = "surat-lahir.pdf"

    detail_without_session = client.get(f"/api/admin/applications/{created['ticket_number']}")
    assert detail_without_session.status_code == 401

    login(client)
    detail = client.get(f"/api/admin/applications/{created['ticket_number']}")
    document = next(
        item for item in detail.json()["documents"] if item["filename"] == document_filename
    )
    assert document["document_id"]
    assert "data" not in document
    assert "storage_key" not in document

    downloaded = client.get(
        f"/api/admin/applications/{created['ticket_number']}/documents/{document['document_id']}"
    )
    assert downloaded.status_code == 200
    assert downloaded.content == raw_by_filename[document_filename]
    assert downloaded.headers["content-type"] == "application/pdf"
    assert (
        client.get(
            f"/api/admin/applications/{created['ticket_number']}/documents/not-a-document"
        ).status_code
        == 404
    )
