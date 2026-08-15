from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.db.database import engine
from app.models.permohonan import PermohonanInformasi
from app.services.information_requests import (
    ApproveCommand,
    CreateInformationRequestCommand,
    InformationRequestDraft,
    InformationRequestService,
    StatusIdentifier,
    _ticket_number,
)


def _valid_draft(**overrides) -> InformationRequestDraft:
    values = {
        "nama_lengkap": "Pemohon Uji",
        "nik": "1234567890123456",
        "alamat": "Jalan Pengujian Nomor 1",
        "pekerjaan": "Peneliti",
        "no_telpon": "081234567890",
        "email": "pemohon@example.com",
        "rincian_informasi": "Rincian informasi publik",
        "tujuan_penggunaan": "Untuk informasi pribadi keluarga",
        "cara_memperoleh": "salinan",
        "cara_mendapatkan_salinan": "email",
    }
    values.update(overrides)
    return InformationRequestDraft(**values)


def _draft_without_validation(**overrides) -> InformationRequestDraft:
    values = {
        "nama_lengkap": "Pemohon Uji",
        "nik": "1234567890123456",
        "alamat": "Jalan Pengujian Nomor 1",
        "pekerjaan": "Peneliti",
        "no_telpon": "081234567890",
        "email": "pemohon@example.com",
        "rincian_informasi": "Rincian informasi publik",
        "tujuan_penggunaan": "Untuk keperluan penelitian",
        "cara_memperoleh": "salinan",
        "cara_mendapatkan_salinan": "email",
    }
    values.update(overrides)
    return InformationRequestDraft.model_construct(**values)


class TestValidate:
    def test_valid_draft_returns_valid_true(self):
        draft = _valid_draft()
        result = InformationRequestService.validate(draft)
        assert result.valid is True
        assert result.missing_fields == []

    def test_missing_required_fields(self):
        draft = _draft_without_validation(nama_lengkap="", alamat="   ", pekerjaan="")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "nama_lengkap" in result.missing_fields
        assert "alamat" in result.missing_fields
        assert "pekerjaan" in result.missing_fields

    def test_invalid_nik_too_short(self):
        draft = _draft_without_validation(nik="123")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "nik" in result.missing_fields

    def test_invalid_nik_letters(self):
        draft = _draft_without_validation(nik="123456789012345A")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "nik" in result.missing_fields

    def test_invalid_email(self):
        draft = _draft_without_validation(email="bukan-email")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "email" in result.missing_fields

    def test_invalid_phone_too_short(self):
        draft = _draft_without_validation(no_telpon="12345")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "no_telpon" in result.missing_fields

    def test_invalid_phone_with_plus(self):
        draft = _draft_without_validation(no_telpon="+628123456789")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "no_telpon" in result.missing_fields

    def test_invalid_cara_memperoleh(self):
        draft = _draft_without_validation(cara_memperoleh="sembarang")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "cara_memperoleh" in result.missing_fields

    def test_invalid_cara_mendapatkan_salinan(self):
        draft = _draft_without_validation(cara_mendapatkan_salinan="sembarang")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "cara_mendapatkan_salinan" in result.missing_fields

    def test_control_characters_rejected(self):
        draft = _draft_without_validation(nama_lengkap="Nama\x00Invalid")
        result = InformationRequestService.validate(draft)
        assert result.valid is False
        assert "nama_lengkap" in result.missing_fields


class TestCreate:
    def test_create_via_public_portal_requires_ktp(self, client: TestClient):
        draft = _valid_draft()
        command = CreateInformationRequestCommand(
            draft=draft,
            source="public_portal",
            ktp_upload=None,
        )
        with Session(engine) as session:
            with pytest.raises(ValueError, match="KTP wajib diunggah"):
                InformationRequestService.create(session, command)

    def test_create_via_gov_agent_works_without_uploads(self, client: TestClient):
        draft = _valid_draft(nik="1111111111111111", email="gov@example.com")
        command = CreateInformationRequestCommand(
            draft=draft,
            source="gov_agent",
            ktp_upload=None,
        )
        with Session(engine) as session:
            result = InformationRequestService.create(session, command)
            assert result.id is not None
            assert result.status == "pending"
            assert result.nik == "1111111111111111"
            assert "PPID" in result.ticket_number
            assert "PENDING-" not in result.ticket_number

    def test_create_requires_tor_for_conditional_purpose(self, client: TestClient):
        draft = _valid_draft(
            nik="3333333333333333",
            email="tor-required@example.com",
            tujuan_penggunaan="Untuk penelitian tugas akhir",
        )
        command = CreateInformationRequestCommand(
            draft=draft,
            source="gov_agent",
            ktp_upload=None,
            tor_upload=None,
        )
        with Session(engine) as session:
            with pytest.raises(ValueError, match="ToR wajib diunggah"):
                InformationRequestService.create(session, command)


class TestLookup:
    def test_lookup_by_ticket_and_nik(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(
            draft=draft,
            source="gov_agent",
        )
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            ticket = created.ticket_number

        with Session(engine) as session:
            identifier = StatusIdentifier(ticket_number=ticket, nik="1234567890123456")
            results = InformationRequestService.lookup(session, identifier)
            assert len(results) == 1
            assert results[0].ticket_number == ticket
            assert results[0].status == "pending"

    def test_lookup_by_ticket_and_nik_returns_empty_for_mismatch(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            ticket = created.ticket_number

        with Session(engine) as session:
            identifier = StatusIdentifier(ticket_number=ticket, nik="0000000000000000")
            results = InformationRequestService.lookup(session, identifier)
            assert results == []

    def test_lookup_by_nik_only(self, client: TestClient):
        for i in range(3):
            draft = _valid_draft(nik="1111111111111111", email=f"test{i}@example.com")
            create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
            with Session(engine) as session:
                InformationRequestService.create(session, create_cmd)

        with Session(engine) as session:
            identifier = StatusIdentifier(nik="1111111111111111")
            results = InformationRequestService.lookup(session, identifier)
            assert len(results) == 3

    def test_lookup_by_nik_limited_to_10(self, client: TestClient):
        for i in range(12):
            draft = _valid_draft(nik="2222222222222222", email=f"many{i}@example.com")
            create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
            with Session(engine) as session:
                InformationRequestService.create(session, create_cmd)

        with Session(engine) as session:
            identifier = StatusIdentifier(nik="2222222222222222")
            results = InformationRequestService.lookup(session, identifier)
            assert len(results) == 10

    def test_status_privacy_no_pii_in_output(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            ticket = created.ticket_number

        with Session(engine) as session:
            identifier = StatusIdentifier(ticket_number=ticket, nik="1234567890123456")
            results = InformationRequestService.lookup(session, identifier)
            status_json = results[0].model_dump()
            assert "nik" not in status_json
            assert "alamat" not in status_json
            assert "email" not in status_json
            assert "no_telpon" not in status_json
            assert "pekerjaan" not in status_json


class TestApproveReject:
    def test_approve_sets_approved_state(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            request_id = created.id
            assert request_id is not None

        with Session(engine) as session:
            cmd = ApproveCommand(
                admin_response="Informasi tersedia.",
                processed_by_user_id=1,
            )
            approved = InformationRequestService.approve(session, request_id, cmd)
            assert approved.status == "approved"
            assert approved.admin_response == "Informasi tersedia."
            assert approved.processed_at is not None
            assert approved.processed_by_user_id == 1

    def test_approve_fails_without_text_or_result(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            request_id = created.id

        with Session(engine) as session:
            cmd = ApproveCommand(admin_response=None, result_upload=None, processed_by_user_id=1)
            with pytest.raises(RuntimeError, match="wajib diberikan"):
                InformationRequestService.approve(session, request_id, cmd)

    def test_approve_fails_when_already_rejected(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            request_id = created.id

        with Session(engine) as session:
            InformationRequestService.reject(session, request_id, "Ditolak.", 1)

        with Session(engine) as session:
            cmd = ApproveCommand(admin_response="Coba setuju.", processed_by_user_id=1)
            with pytest.raises(RuntimeError, match="diproses"):
                InformationRequestService.approve(session, request_id, cmd)

    def test_reject_sets_rejected_state(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            request_id = created.id

        with Session(engine) as session:
            rejected = InformationRequestService.reject(
                session, request_id, "Informasi dikecualikan.", 1
            )
            assert rejected.status == "rejected"
            assert rejected.rejection_reason == "Informasi dikecualikan."
            assert rejected.admin_response is None

    def test_reject_fails_when_already_approved(self, client: TestClient):
        draft = _valid_draft()
        create_cmd = CreateInformationRequestCommand(draft=draft, source="gov_agent")
        with Session(engine) as session:
            created = InformationRequestService.create(session, create_cmd)
            request_id = created.id

        with Session(engine) as session:
            cmd = ApproveCommand(admin_response="Disetujui.", processed_by_user_id=1)
            InformationRequestService.approve(session, request_id, cmd)

        with Session(engine) as session:
            with pytest.raises(RuntimeError, match="diproses"):
                InformationRequestService.reject(session, request_id, "Terlambat.", 1)


class TestTicketGeneration:
    def test_ticket_uses_asia_jakarta_calendar_month(self):
        from datetime import datetime, timezone
        created_at = datetime(2025, 12, 31, 17, 30, tzinfo=timezone.utc)
        assert _ticket_number(9, created_at) == "009/PPID/I/2026"
