from datetime import datetime, timezone
from pathlib import Path

import pytest
from psycopg.conninfo import conninfo_to_dict

from scripts.migrate_legacy import (
    MigrationError,
    copy_files,
    database_dsn,
    find_source_file,
    redact_sensitive,
    ticket_number,
    target_dsn_from_environment,
    transform_legacy,
)


def test_migrated_ticket_uses_asia_jakarta_calendar_month() -> None:
    created_at = datetime(2025, 12, 31, 17, 30, tzinfo=timezone.utc)
    assert ticket_number(9, created_at) == "009/PPID/I/2026"


def test_migration_diagnostics_redact_possible_nik() -> None:
    rendered = redact_sensitive("gagal untuk 1234567890123456 pada file")
    assert "1234567890123456" not in rendered


def test_find_source_file_rebases_container_and_windows_absolute_paths(tmp_path: Path) -> None:
    expected = tmp_path / "applications" / "42" / "ktp.pdf"
    expected.parent.mkdir(parents=True)
    expected.write_bytes(b"%PDF-test")

    assert (
        find_source_file("/app/uploads/applications/42/ktp.pdf", tmp_path)
        == expected.resolve()
    )
    assert (
        find_source_file("C:/legacy/uploads/applications/42/ktp.pdf", tmp_path)
        == expected.resolve()
    )
    assert find_source_file("applications/42/ktp.pdf", tmp_path) == expected.resolve()


def test_find_source_file_rejects_traversal(tmp_path: Path) -> None:
    with pytest.raises(MigrationError, match="Path traversal"):
        find_source_file("../outside.pdf", tmp_path)


def test_target_dsn_safely_quotes_reserved_password_characters(monkeypatch) -> None:
    monkeypatch.delenv("DATABASE_MIGRATION_URL", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("POSTGRES_HOST", "db")
    monkeypatch.setenv("POSTGRES_PORT", "5432")
    monkeypatch.setenv("POSTGRES_DB", "ppid")
    monkeypatch.setenv("POSTGRES_USER", "admin")
    monkeypatch.setenv("POSTGRES_PASSWORD", "p@ss:word")

    dsn = target_dsn_from_environment()

    assert dsn is not None
    assert "password=p@ss:word" in dsn or "password='p@ss:word'" in dsn
    assert "sslmode=require" in dsn


def test_target_dsn_prefers_direct_migration_url(monkeypatch) -> None:
    direct_url = (
        "postgresql://owner:password@db.kaeqhpuzgmbohriyoftc.supabase.co/postgres"
    )
    monkeypatch.setenv("DATABASE_URL", "postgresql://runtime:password@pooler.test/postgres")
    monkeypatch.setenv("DATABASE_MIGRATION_URL", direct_url)

    parameters = conninfo_to_dict(target_dsn_from_environment() or "")
    assert parameters["host"] == "db.kaeqhpuzgmbohriyoftc.supabase.co"
    assert parameters["user"] == "owner"
    assert parameters["sslmode"] == "require"


def test_target_url_rejects_explicit_insecure_ssl() -> None:
    with pytest.raises(MigrationError, match="sslmode"):
        database_dsn(
            "postgresql://owner:password@db.example.test/postgres?sslmode=disable",
            require_ssl=True,
        )


def test_transform_normalizes_status_and_ticket_without_article_content(tmp_path: Path) -> None:
    created_at = datetime(2025, 6, 10, tzinfo=timezone.utc)
    legacy = {
        "users": [],
        "files": [],
        "requests": [
            {
                "id_permohonan": 12,
                "nama_lengkap": "Pemohon Uji",
                "nik": "1234567890123456",
                "alamat": "Alamat",
                "pekerjaan": "Pekerjaan",
                "no_telpon": "081234567890",
                "email": "pemohon@example.test",
                "rincian_informasi": "Rincian",
                "tujuan_penggunaan": "Tujuan",
                "cara_memperoleh": "Melihat",
                "cara_mendapatkan_salinan": "Digital",
                "status_permohonan": "status-tidak-dikenal",
                "created_at": created_at,
                "updated_at": created_at,
            }
        ],
    }

    transformed, warnings = transform_legacy(legacy, tmp_path, tmp_path / "target")

    request = transformed["requests"][0]
    assert request["status"] == "pending"
    assert request["ticket_number"] == "012/PPID/VI/2025"
    assert set(transformed) == {"users", "requests", "files"}
    assert any("status-tidak-dikenal" in warning for warning in warnings)


def test_transform_rejects_nik_that_is_not_exactly_16_digits(tmp_path: Path) -> None:
    now = datetime.now(timezone.utc)
    legacy = {
        "users": [],
        "files": [],
        "requests": [
            {
                "id_permohonan": 1,
                "nama_lengkap": "Pemohon",
                "nik": "123",
                "alamat": "Alamat",
                "pekerjaan": "Pekerjaan",
                "no_telpon": "0812",
                "email": "a@example.test",
                "rincian_informasi": "Rincian",
                "tujuan_penggunaan": "Tujuan",
                "cara_memperoleh": "Digital",
                "cara_mendapatkan_salinan": "Digital",
                "status_permohonan": "pending",
                "created_at": now,
                "updated_at": now,
            }
        ],
    }

    with pytest.raises(MigrationError, match="tepat 16 digit"):
        transform_legacy(legacy, tmp_path, tmp_path / "target")


def test_fixture_preserves_core_counts_metadata_and_physical_files(tmp_path: Path) -> None:
    created_at = datetime(2025, 7, 1, tzinfo=timezone.utc)
    source_root = tmp_path / "legacy-uploads"
    target_root = tmp_path / "new-uploads"
    source_file_dir = source_root / "applications" / "1"
    source_file_dir.mkdir(parents=True)
    ktp_source = source_file_dir / "ktp.pdf"
    tor_source = source_file_dir / "tor.pdf"
    ktp_source.write_bytes(b"%PDF-1.4\nKTP\n%%EOF")
    tor_source.write_bytes(b"%PDF-1.4\nTOR\n%%EOF")

    def request_row(request_id: int, status: str, nik: str) -> dict:
        return {
            "id_permohonan": request_id,
            "nama_lengkap": f"Pemohon {request_id}",
            "nik": nik,
            "alamat": "Alamat lengkap",
            "pekerjaan": "Peneliti",
            "no_telpon": "081234567890",
            "email": f"pemohon{request_id}@example.com",
            "rincian_informasi": "Rincian informasi",
            "tujuan_penggunaan": "Tujuan penelitian",
            "cara_memperoleh": "salinan",
            "cara_mendapatkan_salinan": "email",
            "status_permohonan": status,
            "created_at": created_at,
            "updated_at": created_at,
        }

    legacy = {
        "users": [
            {"id": 1, "username": "admin-a", "hashed_password": "$2b$hash-a"},
            {"id": 2, "username": "admin-b", "hashed_password": "$2b$hash-b"},
        ],
        "requests": [
            request_row(1, "diproses", "1111111111111111"),
            request_row(2, "selesai", "2222222222222222"),
            request_row(3, "ditolak", "3333333333333333"),
        ],
        "files": [
            {
                "id_berkas": 10,
                "id_permohonan": 1,
                "jenis_berkas": "ktp",
                "nama_file_asli": "identitas.pdf",
                "path_file": "/app/uploads/applications/1/ktp.pdf",
                "tipe_mime": "application/pdf",
                "ukuran_file": ktp_source.stat().st_size,
                "uploaded_at": created_at,
            },
            {
                "id_berkas": 11,
                "id_permohonan": 1,
                "jenis_berkas": "tor",
                "nama_file_asli": "kerangka.pdf",
                "path_file": "uploads/applications/1/tor.pdf",
                "tipe_mime": "application/pdf",
                "ukuran_file": tor_source.stat().st_size,
                "uploaded_at": created_at,
            },
        ],
        # Unrelated legacy content is deliberately ignored by the service-only
        # migration.
        "scraped_information": [{"id": 999, "title": "Tidak dimigrasikan"}],
    }

    transformed, warnings = transform_legacy(legacy, source_root, target_root)
    assert len(transformed["users"]) == 2
    assert len(transformed["requests"]) == 3
    assert len(transformed["files"]) == 2
    assert set(transformed) == {"users", "requests", "files"}
    assert transformed["users"][0]["hashed_password"] == "$2b$hash-a"
    assert [row["status"] for row in transformed["requests"]] == [
        "pending",
        "approved",
        "rejected",
    ]
    assert warnings == []

    created_files: list[Path] = []
    copy_files(transformed["files"], created_files)
    assert len(created_files) == 2
    assert {path.read_bytes() for path in created_files} == {
        ktp_source.read_bytes(),
        tor_source.read_bytes(),
    }
