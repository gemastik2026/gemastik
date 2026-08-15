from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.core.config import settings
from app.api import admin as admin_api
from app.db.database import engine
from app.models.permohonan import BerkasDokumen, PermohonanInformasi

ADMIN_USERNAME = "admin-test"
ADMIN_PASSWORD = "password-test-123"


def test_auth_cookie_logout_and_admin_protection(client: TestClient) -> None:
    assert client.get("/api/admin/dashboard/summary").status_code == 401
    assert client.post(
        "/api/auth/login",
        json={"username": ADMIN_USERNAME, "password": "salah"},
    ).status_code == 401

    login = client.post(
        "/api/auth/login",
        json={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD},
    )
    assert login.status_code == 200
    cookie = login.headers["set-cookie"]
    assert "HttpOnly" in cookie
    assert "SameSite=strict" in cookie
    assert client.get("/api/auth/me").json()["username"] == ADMIN_USERNAME

    logout = client.post("/api/auth/logout")
    assert logout.status_code == 200
    assert client.get("/api/auth/me").status_code == 401


def test_csrf_origin_guard_blocks_state_change(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    request_id = submit_request().json()["id"]
    response = authenticated_client.post(
        f"/api/admin/permohonan/{request_id}/reject",
        headers={"Origin": "https://evil.example.test"},
        json={"rejection_reason": "Tidak boleh diproses dari origin asing."},
    )
    assert response.status_code == 403

    without_origin = authenticated_client.post(
        f"/api/admin/permohonan/{request_id}/reject",
        headers={"Origin": ""},
        json={"rejection_reason": "Tidak boleh diproses tanpa origin."},
    )
    assert without_origin.status_code == 403


def test_admin_information_cms_routes_are_removed(authenticated_client: TestClient) -> None:
    assert authenticated_client.get("/api/admin/informasi").status_code == 404
    assert authenticated_client.post("/api/admin/informasi", json={}).status_code == 404


def test_reject_requires_reason_and_status_is_terminal(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    client = authenticated_client
    submitted = submit_request()
    request_id = submitted.json()["id"]

    empty = client.post(
        f"/api/admin/permohonan/{request_id}/reject",
        json={"rejection_reason": "   "},
    )
    assert empty.status_code == 422

    rejected = client.post(
        f"/api/admin/permohonan/{request_id}/reject",
        json={"rejection_reason": "Informasi dikecualikan berdasarkan ketentuan."},
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"

    terminal = client.post(
        f"/api/admin/permohonan/{request_id}/approve",
        data={"admin_response": "Tidak boleh berubah lagi"},
    )
    assert terminal.status_code == 409

    status_response = client.post(
        "/api/public/permohonan/status",
        json={
            "ticket_number": submitted.json()["ticket_number"],
            "nik": "1234567890123456",
        },
    ).json()
    assert status_response["rejection_reason"].startswith("Informasi dikecualikan")


def test_approve_requires_answer_or_result_and_allows_result_download(
    authenticated_client: TestClient,
    submit_request,
    xlsx_bytes: bytes,
) -> None:
    client = authenticated_client
    submitted = submit_request()
    request_id = submitted.json()["id"]
    assert client.post(f"/api/admin/permohonan/{request_id}/approve").status_code == 422

    approved = client.post(
        f"/api/admin/permohonan/{request_id}/approve",
        files={
            "result": (
                "hasil.xlsx",
                xlsx_bytes,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved"
    result = next(item for item in approved.json()["berkas"] if item["jenis_berkas"] == "result")

    lookup = {
        "ticket_number": submitted.json()["ticket_number"],
        "nik": "1234567890123456",
    }
    public_status = client.post("/api/public/permohonan/status", json=lookup).json()
    assert public_status["result_file"]["id"] == result["id"]
    download = client.post(
        f"/api/public/permohonan/hasil/{result['id']}/download",
        json=lookup,
    )
    assert download.status_code == 200
    assert download.content == xlsx_bytes
    assert download.headers["cache-control"] == "no-store"


def test_approve_text_only_and_rejects_fake_result(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    client = authenticated_client
    invalid_request = submit_request(nik="1111111111111111")
    invalid_id = invalid_request.json()["id"]
    invalid_file = client.post(
        f"/api/admin/permohonan/{invalid_id}/approve",
        files={"result": ("hasil.pdf", b"bukan pdf", "application/pdf")},
    )
    assert invalid_file.status_code == 422
    assert client.get(f"/api/admin/permohonan/{invalid_id}").json()["status"] == "pending"

    invalid_text = client.post(
        f"/api/admin/permohonan/{invalid_id}/approve",
        data={"admin_response": "Jawaban\x00tidak valid"},
    )
    assert invalid_text.status_code == 422

    text_request = submit_request(nik="2222222222222222")
    approved = client.post(
        f"/api/admin/permohonan/{text_request.json()['id']}/approve",
        data={"admin_response": "Informasi tersedia pada portal resmi."},
    )
    assert approved.status_code == 200
    assert approved.json()["admin_response"].startswith("Informasi tersedia")


def test_private_download_handles_missing_and_traversal_paths(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    client = authenticated_client
    submitted = submit_request()
    request_id = submitted.json()["id"]
    with Session(engine) as session:
        file = session.exec(
            select(BerkasDokumen).where(BerkasDokumen.permohonan_id == request_id)
        ).one()
        file_id = file.id
        physical_path = settings.UPLOAD_DIR / file.storage_path

    assert client.get(f"/api/admin/berkas/{file_id}/download").status_code == 200
    physical_path.unlink()
    assert client.get(f"/api/admin/berkas/{file_id}/download").status_code == 404

    with Session(engine) as session:
        file = session.get(BerkasDokumen, file_id)
        assert file is not None
        file.storage_path = "../secret.pdf"
        session.add(file)
        session.commit()
    assert client.get(f"/api/admin/berkas/{file_id}/download").status_code == 404


def test_dashboard_and_request_filters(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    client = authenticated_client
    first = submit_request()
    second = submit_request(nik="9999999999999999", email="lain@example.com")
    client.post(
        f"/api/admin/permohonan/{second.json()['id']}/reject",
        json={"rejection_reason": "Permohonan tidak dapat dipenuhi."},
    )
    summary = client.get("/api/admin/dashboard/summary")
    assert summary.json() == {
        "total": 2,
        "pending": 1,
        "approved": 0,
        "rejected": 1,
        "objections_total": 0,
        "objections_pending": 0,
        "objections_responded": 0,
    }
    assert len(client.get("/api/admin/dashboard/activity", params={"days": 30}).json()) == 30
    assert len(client.get("/api/admin/dashboard/recent", params={"limit": 1}).json()) == 1

    queue = client.get("/api/admin/permohonan", params={"status": "pending"}).json()
    history = client.get(
        "/api/admin/permohonan",
        params={"status": "approved,rejected"},
    ).json()
    assert [item["id"] for item in queue["items"]] == [first.json()["id"]]
    assert [item["id"] for item in history["items"]] == [second.json()["id"]]


def test_dashboard_groups_activity_by_asia_jakarta_day(
    authenticated_client: TestClient,
    submit_request,
    monkeypatch,
) -> None:
    submitted = submit_request()
    boundary = datetime(2025, 12, 31, 17, 30, tzinfo=timezone.utc)
    with Session(engine) as session:
        request = session.get(PermohonanInformasi, submitted.json()["id"])
        assert request is not None
        request.created_at = boundary
        session.add(request)
        session.commit()

    monkeypatch.setattr(
        admin_api,
        "utc_now",
        lambda: datetime(2025, 12, 31, 18, 0, tzinfo=timezone.utc),
    )
    activity = authenticated_client.get(
        "/api/admin/dashboard/activity",
        params={"days": 1},
    )
    assert activity.status_code == 200
    assert activity.json() == [
        {"date": "2026-01-01", "requests": 1, "objections": 0}
    ]


def test_admin_objection_list_detail_response_and_private_file(
    authenticated_client: TestClient,
    submit_objection,
    pdf_bytes: bytes,
) -> None:
    submitted = submit_objection(with_file=True)
    assert submitted.status_code == 201
    objection_id = submitted.json()["id"]

    queue = authenticated_client.get(
        "/api/admin/keberatan",
        params={"status": "pending", "search": submitted.json()["ticket_number"]},
    )
    assert queue.status_code == 200
    assert [item["id"] for item in queue.json()["items"]] == [objection_id]

    detail = authenticated_client.get(f"/api/admin/keberatan/{objection_id}")
    assert detail.status_code == 200
    assert detail.json()["status"] == "pending"
    assert detail.json()["berkas"]["tipe_mime"] == "application/pdf"
    assert detail.json()["berkas"]["jenis_berkas"] == "dokumen_pendukung"
    assert [item["jenis_berkas"] for item in detail.json()["berkas_items"]] == [
        "dokumen_pendukung"
    ]
    download = authenticated_client.get(
        f"/api/admin/keberatan/{objection_id}/berkas/download"
    )
    assert download.status_code == 200
    assert download.content == pdf_bytes
    assert download.headers["cache-control"] == "no-store"

    empty = authenticated_client.post(
        f"/api/admin/keberatan/{objection_id}/respond",
        json={"admin_response": "   "},
    )
    assert empty.status_code == 422
    responded = authenticated_client.post(
        f"/api/admin/keberatan/{objection_id}/respond",
        json={"admin_response": "Keberatan telah ditelaah oleh Atasan PPID."},
    )
    assert responded.status_code == 200
    assert responded.json()["status"] == "responded"
    assert responded.json()["processed_at"] is not None
    assert responded.json()["processed_by_user_id"] is not None

    terminal = authenticated_client.post(
        f"/api/admin/keberatan/{objection_id}/respond",
        json={"admin_response": "Tidak boleh ditanggapi dua kali."},
    )
    assert terminal.status_code == 409
    history = authenticated_client.get(
        "/api/admin/keberatan", params={"status": "responded"}
    ).json()
    assert [item["id"] for item in history["items"]] == [objection_id]

    summary = authenticated_client.get("/api/admin/dashboard/summary").json()
    assert summary["objections_total"] == 1
    assert summary["objections_pending"] == 0
    assert summary["objections_responded"] == 1
    recent = authenticated_client.get("/api/admin/dashboard/recent-objections").json()
    assert recent[0]["id"] == objection_id


def test_admin_objection_detail_exposes_and_downloads_both_attachment_slots(
    authenticated_client: TestClient,
    submit_objection,
    pdf_bytes: bytes,
) -> None:
    submitted = submit_objection(
        with_file=True,
        file_ktp=("identitas.pdf", pdf_bytes, "application/pdf"),
    )
    assert submitted.status_code == 201
    objection_id = submitted.json()["id"]

    detail = authenticated_client.get(f"/api/admin/keberatan/{objection_id}")
    assert detail.status_code == 200
    files = {item["jenis_berkas"]: item for item in detail.json()["berkas_items"]}
    assert set(files) == {"ktp", "dokumen_pendukung"}
    assert files["ktp"]["nama_file_asli"] == "identitas.pdf"
    assert files["dokumen_pendukung"]["nama_file_asli"] == "pendukung.pdf"

    for jenis_berkas in ("ktp", "dokumen_pendukung"):
        download = authenticated_client.get(
            f"/api/admin/keberatan/{objection_id}/berkas/download",
            params={"jenis_berkas": jenis_berkas},
        )
        assert download.status_code == 200
        assert download.content == pdf_bytes
