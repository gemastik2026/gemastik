from __future__ import annotations

import re
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app.api.public import _objection_ticket_number, _ticket_number
from app.db.database import get_db
from app.main import app


def test_ticket_uses_asia_jakarta_calendar_month() -> None:
    # 17:30 UTC on New Year's Eve is already 00:30 on 1 January in Bojonegoro.
    created_at = datetime(2025, 12, 31, 17, 30, tzinfo=timezone.utc)
    assert _ticket_number(9, created_at) == "009/PPID/I/2026"
    assert _objection_ticket_number(9, created_at) == "009/KBR/I/2026"


def test_database_error_does_not_log_nik(
    client: TestClient,
    caplog,
) -> None:
    nik = "1234567890123456"

    class BrokenSession:
        def exec(self, *_args, **_kwargs):
            raise SQLAlchemyError(f"bound parameter nik={nik}")

    def broken_database():
        yield BrokenSession()

    app.dependency_overrides[get_db] = broken_database
    try:
        response = client.post(
            "/api/public/permohonan/status",
            json={"ticket_number": "001/PPID/I/2026", "nik": nik},
        )
    finally:
        app.dependency_overrides.pop(get_db, None)

    assert response.status_code == 503
    assert response.json() == {
        "detail": "Layanan sementara tidak tersedia. Silakan coba lagi."
    }
    assert nik not in caplog.text


def test_public_information_runtime_routes_are_removed(client: TestClient) -> None:
    assert client.get("/api/public/informasi").status_code == 404
    assert client.get("/api/public/informasi/contoh").status_code == 404


def test_submit_returns_unique_persistent_ticket_and_private_status(
    client: TestClient,
    authenticated_client: TestClient,
    submit_request,
) -> None:
    first = submit_request()
    second = submit_request(nik="9999999999999999", email="kedua@example.com")
    assert first.status_code == second.status_code == 201
    first_payload = first.json()
    second_payload = second.json()
    assert first_payload["ticket_number"] != second_payload["ticket_number"]
    assert re.fullmatch(r"001/PPID/[IVXLCDM]+/\d{4}", first_payload["ticket_number"])

    lookup = {
        "ticket_number": first_payload["ticket_number"],
        "nik": "1234567890123456",
    }
    status_response = client.post("/api/public/permohonan/status", json=lookup)
    assert status_response.status_code == 200
    status_payload = status_response.json()
    assert set(status_payload) == {
        "ticket_number",
        "rincian_informasi",
        "status",
        "created_at",
        "processed_at",
        "admin_response",
        "rejection_reason",
        "result_file",
    }
    assert status_payload["status"] == "pending"
    assert not ({"nik", "alamat", "email", "no_telpon", "berkas"} & set(status_payload))

    wrong_nik = client.post(
        "/api/public/permohonan/status",
        json={**lookup, "nik": "0000000000000000"},
    )
    wrong_ticket = client.post(
        "/api/public/permohonan/status",
        json={**lookup, "ticket_number": "999/PPID/I/2000"},
    )
    assert wrong_nik.status_code == wrong_ticket.status_code == 404
    assert wrong_nik.json() == wrong_ticket.json() == {
        "detail": "Permohonan tidak ditemukan"
    }

    admin_detail = authenticated_client.get(
        f"/api/admin/permohonan/{first_payload['id']}"
    ).json()
    ktp_id = next(item["id"] for item in admin_detail["berkas"] if item["jenis_berkas"] == "ktp")
    forbidden_file = client.post(
        f"/api/public/permohonan/hasil/{ktp_id}/download",
        json=lookup,
    )
    assert forbidden_file.status_code == 404


def test_submit_validates_text_identity_methods_and_uploads(
    submit_request,
    pdf_bytes: bytes,
) -> None:
    invalid_values = [
        {"nik": "123"},
        {"nama_lengkap": "A"},
        {"alamat": "X"},
        {"no_telpon": "+628123456789"},
        {"rincian_informasi": "pendek"},
        {"cara_memperoleh": "sembarang"},
        {"cara_mendapatkan_salinan": "sembarang"},
    ]
    for overrides in invalid_values:
        assert submit_request(**overrides).status_code == 422

    fake_pdf = submit_request(
        ktp=("ktp.pdf", b"<html>bukan PDF</html>", "application/pdf")
    )
    assert fake_pdf.status_code == 422

    mismatched_mime = submit_request(
        ktp=("ktp.pdf", pdf_bytes, "image/jpeg")
    )
    assert mismatched_mime.status_code == 422

    oversized = submit_request(
        ktp=("ktp.pdf", b"%PDF-" + b"x" * (5 * 1024 * 1024), "application/pdf")
    )
    assert oversized.status_code == 413


def test_public_submit_requires_tor_for_conditional_purpose(
    submit_request,
) -> None:
    response = submit_request(tujuan_penggunaan="Untuk penelitian tugas akhir")
    assert response.status_code == 422
    assert "ToR wajib diunggah" in response.json()["detail"]


def test_submit_accepts_safe_tor_and_sanitizes_traversal_filename(
    authenticated_client: TestClient,
    submit_request,
    docx_bytes: bytes,
    pdf_bytes: bytes,
) -> None:
    response = submit_request(
        tujuan_penggunaan="Untuk penelitian tugas akhir",
        ktp=("../../identitas.pdf", pdf_bytes, "application/pdf"),
        tor=(
            "kerangka.docx",
            docx_bytes,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
    )
    assert response.status_code == 201
    detail = authenticated_client.get(
        f"/api/admin/permohonan/{response.json()['id']}"
    ).json()
    names = {item["jenis_berkas"]: item["nama_file_asli"] for item in detail["berkas"]}
    assert names == {"ktp": "identitas.pdf", "tor": "kerangka.docx"}
    assert all(".." not in name and "/" not in name for name in names.values())


def test_objection_submission_links_identity_safely_and_is_unique(
    authenticated_client: TestClient,
    submit_request,
    submit_objection,
    pdf_bytes: bytes,
) -> None:
    original = submit_request()
    submitted = submit_objection(
        request_response=original,
        file_pendukung=("../../pendukung.pdf", pdf_bytes, "application/pdf"),
    )
    assert submitted.status_code == 201
    payload = submitted.json()
    assert re.fullmatch(r"001/KBR/[IVXLCDM]+/\d{4}", payload["ticket_number"])
    assert payload["status"] == "pending"

    detail = authenticated_client.get(f"/api/admin/keberatan/{payload['id']}")
    assert detail.status_code == 200
    assert detail.json()["permohonan_id"] == original.json()["id"]
    assert detail.json()["berkas"]["nama_file_asli"] == "pendukung.pdf"

    duplicate = submit_objection(request_response=original)
    assert duplicate.status_code == 409
    assert duplicate.json() == {"detail": "Keberatan untuk permohonan ini sudah terdaftar"}

    wrong_name = submit_objection(nama_lengkap="Orang Lain")
    wrong_email = submit_objection(email="orang-lain@example.com")
    assert wrong_name.status_code == wrong_email.status_code == 404
    assert wrong_name.json() == wrong_email.json() == {
        "detail": "Permohonan tidak ditemukan atau data pengaju tidak sesuai"
    }


def test_objection_validates_declaration_type_text_and_upload(
    submit_objection,
    pdf_bytes: bytes,
) -> None:
    assert submit_objection(pernyataan_disetujui="false").status_code == 422
    assert submit_objection(jenis_keberatan="Jenis sembarang").status_code == 422
    assert submit_objection(alasan_keberatan="pendek").status_code == 422
    assert submit_objection(no_telpon="abc").status_code == 422
    fake = submit_objection(
        file_pendukung=("pendukung.pdf", b"bukan pdf", "application/pdf")
    )
    assert fake.status_code == 422
    mismatched = submit_objection(
        file_pendukung=("pendukung.pdf", pdf_bytes, "image/jpeg")
    )
    assert mismatched.status_code == 422
    oversized = submit_objection(
        file_pendukung=(
            "pendukung.pdf",
            b"%PDF-" + b"x" * (10 * 1024 * 1024),
            "application/pdf",
        )
    )
    assert oversized.status_code == 413


def test_completed_request_archive_filters_and_never_exposes_identity(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    first = submit_request()
    second = submit_request(nik="9999999999999999", email="kedua@example.com")
    pending = submit_request(nik="8888888888888888", email="pending@example.com")
    authenticated_client.post(
        f"/api/admin/permohonan/{first.json()['id']}/approve",
        data={"admin_response": "Dokumen anggaran tersedia."},
    )
    authenticated_client.post(
        f"/api/admin/permohonan/{second.json()['id']}/reject",
        json={"rejection_reason": "Informasi dikecualikan."},
    )

    response = authenticated_client.get("/api/public/data-permohonan")
    assert response.status_code == 200
    payload = response.json()
    assert payload["total"] == 2
    assert len(payload["years"]) == 1
    assert pending.json()["id"] not in {item["id"] for item in payload["items"]}
    safe_fields = {
        "id",
        "ticket_number",
        "rincian_informasi",
        "status",
        "created_at",
        "processed_at",
    }
    assert all(set(item) == safe_fields for item in payload["items"])
    assert all(
        not ({"admin_response", "rejection_reason"} & set(item))
        for item in payload["items"]
    )
    serialized = response.text.lower()
    assert "pemohon uji" not in serialized
    assert "1234567890123456" not in serialized
    assert "pemohon@example.com" not in serialized

    approved = authenticated_client.get(
        "/api/public/data-permohonan",
        params={
            "decision": "approved",
            "search": "rincian informasi",
            "year": payload["years"][0],
            "page_size": 1,
        },
    ).json()
    assert approved["total"] == 1
    assert approved["items"][0]["status"] == "approved"
    assert authenticated_client.get(
        "/api/public/data-permohonan", params={"decision": "invalid"}
    ).status_code == 422
