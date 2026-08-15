from __future__ import annotations

import json

from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.db.database import engine
from app.models.keberatan import BerkasKeberatan, KeberatanInformasi


INTEGRATION_TOKEN = "integration-test-token-with-at-least-32-chars"
DRAFT = {
    "nama_lengkap": "Pemohon Integrasi",
    "nik": "1234567890123456",
    "alamat": "Jalan Integrasi Nomor 1",
    "pekerjaan": "Peneliti",
    "no_telpon": "081234567890",
    "email": "integrasi@example.com",
    "rincian_informasi": "Rincian informasi untuk integrasi",
    "tujuan_penggunaan": "Untuk informasi publik keluarga",
    "cara_memperoleh": "salinan",
    "cara_mendapatkan_salinan": "email",
}
OBJECTION_DRAFT = {
    "nama_lengkap": DRAFT["nama_lengkap"],
    "email": DRAFT["email"],
    "alamat": DRAFT["alamat"],
    "no_telpon": DRAFT["no_telpon"],
    "nomor_permohonan": "",
    "jenis_keberatan": "Tidak ditanggapinya permintaan informasi",
    "alasan_keberatan": "Permintaan belum memperoleh tanggapan yang diperlukan.",
    "kasus_posisi": "Permohonan telah diajukan dan belum menerima tindak lanjut.",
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
    assert result["json"]["issues"] == []


def test_validate_invalid_draft(client: TestClient) -> None:
    bad = {**DRAFT, "email": "bukan-email"}
    result = _integration_post(client, "/information-requests/validate", bad)
    assert result["status_code"] == 200
    assert result["json"]["valid"] is False
    assert "email" in result["json"]["missing_fields"]


def test_validate_objection_checks_parent_without_writing(client: TestClient) -> None:
    result = _integration_post(
        client,
        "/objections/validate",
        {
            **OBJECTION_DRAFT,
            "nomor_permohonan": "PPID-NOT-FOUND",
        },
    )
    assert result["status_code"] == 200
    assert result["json"]["valid"] is False
    assert result["json"]["issues"]


def test_lookup_by_ticket_returns_page(client: TestClient) -> None:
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
        {"ticket_number": ticket},
    )
    assert result["status_code"] == 200
    page = result["json"]
    assert page["page"] == 1
    assert page["page_size"] == 1
    assert page["total_items"] == 1
    assert page["total_pages"] == 1
    assert len(page["items"]) == 1
    status_read = page["items"][0]
    assert status_read["record_type"] == "information_request"
    assert status_read["ticket_number"] == ticket
    assert status_read["status"] == "pending"
    assert "nik" not in status_read

    mismatch = _integration_post(
        client,
        "/information-requests/lookup",
        {"ticket_number": ticket, "nik": "0000000000000000"},
    )
    assert mismatch["status_code"] == 200
    assert mismatch["json"] == []


def test_lookup_by_nik_returns_newest_first_pages(client: TestClient) -> None:
    tickets: list[str] = []
    for i in range(6):
        draft = {**DRAFT, "email": f"multi{i}@example.com"}
        result = _integration_post(
            client,
            "/information-requests",
            draft,
            headers={"Idempotency-Key": f"multi-lookup-{i}"},
        )
        assert result["status_code"] == 201
        tickets.append(result["json"]["ticket_number"])

    first_page = _integration_post(
        client,
        "/information-requests/lookup",
        {"nik": DRAFT["nik"], "page": 1, "page_size": 3},
    )
    assert first_page["status_code"] == 200
    assert first_page["json"]["page"] == 1
    assert first_page["json"]["page_size"] == 3
    assert first_page["json"]["total_items"] == 6
    assert first_page["json"]["total_pages"] == 2
    assert [item["ticket_number"] for item in first_page["json"]["items"]] == tickets[-1:-4:-1]
    assert all("nik" not in item for item in first_page["json"]["items"])

    second_page = _integration_post(
        client,
        "/information-requests/lookup",
        {"nik": DRAFT["nik"], "page": 2, "page_size": 3},
    )
    assert second_page["status_code"] == 200
    assert [item["ticket_number"] for item in second_page["json"]["items"]] == tickets[-4::-1]


def test_lookup_rejects_multiple_identifiers_and_ticket_pagination(client: TestClient) -> None:
    both = _integration_post(
        client,
        "/information-requests/lookup",
        {"ticket_number": "PPID-001", "nik": DRAFT["nik"]},
    )
    assert both["status_code"] == 422

    paged_ticket = _integration_post(
        client,
        "/information-requests/lookup",
        {"ticket_number": "PPID-001", "page": 2},
    )
    assert paged_ticket["status_code"] == 422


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


def test_create_rejects_conditional_purpose_without_tor(client: TestClient) -> None:
    result = _integration_post(
        client,
        "/information-requests",
        {**DRAFT, "tujuan_penggunaan": "Untuk penelitian tugas akhir"},
        headers={"Idempotency-Key": "conditional-tor-required"},
    )
    assert result["status_code"] == 422
    assert "ToR wajib diunggah" in result["json"]["detail"]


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


def test_create_objection_is_idempotent_and_lookup_supports_objection(
    client: TestClient,
) -> None:
    request = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "objection-parent-key"},
    )
    assert request["status_code"] == 201
    parent_ticket = request["json"]["ticket_number"]
    draft = {**OBJECTION_DRAFT, "nomor_permohonan": parent_ticket}

    first = _integration_post(
        client,
        "/objections",
        draft,
        headers={"Idempotency-Key": "objection-create-key"},
    )
    assert first["status_code"] == 201
    assert first["json"]["status"] == "submitted"
    objection_ticket = first["json"]["ticket_number"]

    duplicate = _integration_post(
        client,
        "/objections",
        draft,
        headers={"Idempotency-Key": "objection-create-key"},
    )
    assert duplicate["status_code"] == 200
    assert duplicate["json"] == {
        "status": "duplicate",
        "ticket_number": objection_ticket,
    }

    lookup = _integration_post(
        client,
        "/information-requests/lookup",
        {"ticket_number": objection_ticket},
    )
    assert lookup["status_code"] == 200
    assert lookup["json"]["page"] == 1
    assert lookup["json"]["page_size"] == 1
    assert lookup["json"]["total_items"] == 1
    assert lookup["json"]["total_pages"] == 1
    assert lookup["json"]["items"][0]["record_type"] == "objection"
    assert lookup["json"]["items"][0]["parent_ticket_number"] == parent_ticket
    assert lookup["json"]["items"][0]["objection_type"] == draft["jenis_keberatan"]
    assert lookup["json"]["items"][0]["objection_reason"] == draft["alasan_keberatan"]
    assert not (
        {"nik", "nama_lengkap", "email", "alamat", "no_telpon"}
        & set(lookup["json"]["items"][0])
    )


def test_create_objection_detects_idempotency_conflict(client: TestClient) -> None:
    request = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "objection-conflict-parent"},
    )
    parent_ticket = request["json"]["ticket_number"]
    draft = {**OBJECTION_DRAFT, "nomor_permohonan": parent_ticket}
    first = _integration_post(
        client,
        "/objections",
        draft,
        headers={"Idempotency-Key": "objection-conflict-key"},
    )
    assert first["status_code"] == 201

    conflict = _integration_post(
        client,
        "/objections",
        {**draft, "alasan_keberatan": "Alasan keberatan yang berbeda dari sebelumnya."},
        headers={"Idempotency-Key": "objection-conflict-key"},
    )
    assert conflict["status_code"] == 409
    assert conflict["json"]["detail"] == "IDEMPOTENCY_CONFLICT"


def test_create_objection_rejects_mismatched_identity(client: TestClient) -> None:
    request = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "objection-identity-parent"},
    )
    result = _integration_post(
        client,
        "/objections",
        {
            **OBJECTION_DRAFT,
            "nomor_permohonan": request["json"]["ticket_number"],
            "email": "orang-lain@example.com",
        },
        headers={"Idempotency-Key": "objection-identity-key"},
    )
    assert result["status_code"] == 404


def test_create_with_documents_via_multipart(client: TestClient, pdf_bytes: bytes) -> None:
    draft_json = json.dumps(DRAFT)
    response = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={
            "ktp": ("ktp.pdf", pdf_bytes, "application/pdf"),
        },
        headers={
            **AUTH,
            "Idempotency-Key": "multipart-create-key",
        },
    )
    assert response.status_code == 201
    data = response.json()
    assert data["status"] == "submitted"
    assert data["ticket_number"] != ""


def test_create_objection_with_two_optional_documents_via_multipart(
    client: TestClient,
    pdf_bytes: bytes,
    docx_bytes: bytes,
) -> None:
    parent = _integration_post(
        client,
        "/information-requests",
        DRAFT,
        headers={"Idempotency-Key": "objection-attachments-parent"},
    )
    assert parent["status_code"] == 201
    draft = {**OBJECTION_DRAFT, "nomor_permohonan": parent["json"]["ticket_number"]}

    response = client.post(
        "/integration/v1/objections",
        data={"draft": json.dumps(draft)},
        files={
            "ktp": ("ktp.pdf", pdf_bytes, "application/pdf"),
            "dokumen_pendukung": (
                "pendukung.docx",
                docx_bytes,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
        },
        headers={
            **AUTH,
            "Idempotency-Key": "objection-attachments-key",
        },
    )
    assert response.status_code == 201

    with Session(engine) as session:
        objection = session.exec(
            select(KeberatanInformasi).where(
                KeberatanInformasi.ticket_number == response.json()["ticket_number"]
            )
        ).one()
        files = session.exec(
            select(BerkasKeberatan).where(
                BerkasKeberatan.keberatan_id == objection.id
            )
        ).all()
        assert {file.jenis_berkas for file in files} == {"ktp", "dokumen_pendukung"}


def test_create_multipart_idempotency_same_hash(client: TestClient, pdf_bytes: bytes) -> None:
    key = "multipart-dup-key"
    draft_json = json.dumps(DRAFT)
    first = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={"ktp": ("ktp.pdf", pdf_bytes, "application/pdf")},
        headers={**AUTH, "Idempotency-Key": key},
    )
    assert first.status_code == 201

    second = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={"ktp": ("ktp.pdf", pdf_bytes, "application/pdf")},
        headers={**AUTH, "Idempotency-Key": key},
    )
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate"
    assert second.json()["ticket_number"] == first.json()["ticket_number"]

    changed_attachment = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={"ktp": ("ktp.pdf", pdf_bytes + b"%different", "application/pdf")},
        headers={**AUTH, "Idempotency-Key": key},
    )
    assert changed_attachment.status_code == 409
    assert changed_attachment.json()["detail"] == "IDEMPOTENCY_CONFLICT"


def test_create_multipart_rejects_invalid_file_type(client: TestClient) -> None:
    draft_json = json.dumps(DRAFT)
    response = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={"ktp": ("ktp.exe", b"fake-content", "application/x-msdownload")},
        headers={**AUTH, "Idempotency-Key": "invalid-file-key"},
    )
    assert response.status_code == 422


def test_create_multipart_rejects_large_file(client: TestClient) -> None:
    draft_json = json.dumps(DRAFT)
    response = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={"ktp": ("ktp.pdf", b"x" * (6 * 1024 * 1024), "application/pdf")},
        headers={**AUTH, "Idempotency-Key": "large-file-key"},
    )
    assert response.status_code == 413


def test_create_multipart_with_optional_tor(client: TestClient, pdf_bytes: bytes) -> None:
    draft_json = json.dumps(DRAFT)
    response = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        files={
            "ktp": ("ktp.pdf", pdf_bytes, "application/pdf"),
            "tor": ("tor.pdf", pdf_bytes, "application/pdf"),
        },
        headers={**AUTH, "Idempotency-Key": "multipart-with-tor-key"},
    )
    assert response.status_code == 201
    assert response.json()["status"] == "submitted"


def test_create_multipart_rejects_missing_ktp(client: TestClient) -> None:
    draft_json = json.dumps(DRAFT)
    response = client.post(
        "/integration/v1/information-requests",
        data={"draft": draft_json},
        headers={**AUTH, "Idempotency-Key": "missing-ktp-key"},
    )
    assert response.status_code == 422


def test_search_public_information_and_service_statistics(
    authenticated_client: TestClient,
    submit_request,
) -> None:
    submitted = submit_request()
    approved = authenticated_client.post(
        f"/api/admin/permohonan/{submitted.json()['id']}/approve",
        data={"admin_response": "Informasi tersedia untuk publik."},
    )
    assert approved.status_code == 200

    search = _integration_post(
        authenticated_client,
        "/public-information/search",
        {
            "search": "rincian informasi",
            "decision": "approved",
            "page": 1,
            "page_size": 10,
        },
    )
    assert search["status_code"] == 200
    assert search["json"]["total"] == 1
    assert search["json"]["items"][0]["status"] == "approved"
    assert set(search["json"]["items"][0]) == {
        "ticket_number",
        "rincian_informasi",
        "status",
        "created_at",
        "processed_at",
    }

    statistics = _integration_post(
        authenticated_client,
        "/statistics",
        {},
    )
    assert statistics["status_code"] == 200
    assert statistics["json"]["information_requests"] == {
        "total": 1,
        "pending": 0,
        "approved": 1,
        "rejected": 0,
    }
    assert statistics["json"]["objections"] == {
        "total": 0,
        "pending": 0,
        "responded": 0,
    }
