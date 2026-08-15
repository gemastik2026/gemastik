"""Isolated SQLite fixtures for the conventional portal API tests."""

from __future__ import annotations

import io
import os
import shutil
import tempfile
import zipfile
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

TEST_ORIGIN = "http://testserver"
ADMIN_USERNAME = "admin-test"
ADMIN_PASSWORD = "password-test-123"
TEST_UPLOAD_ROOT = Path(tempfile.mkdtemp(prefix="ppid-portal-tests-"))

# These values must exist before importing app modules because settings and the
# SQLAlchemy engine are module-level singletons.
os.environ["DATABASE_URL"] = "sqlite://"
os.environ["SECRET_KEY"] = "test-secret-key-with-at-least-32-characters"
os.environ["ENVIRONMENT"] = "test"
os.environ["CORS_ORIGINS"] = TEST_ORIGIN
os.environ["COOKIE_SECURE"] = "false"
os.environ["COOKIE_SAMESITE"] = "strict"
os.environ["FIRST_ADMIN_USERNAME"] = ADMIN_USERNAME
os.environ["FIRST_ADMIN_PASSWORD"] = ADMIN_PASSWORD
os.environ["UPLOAD_DIR"] = str(TEST_UPLOAD_ROOT)
os.environ["PPID_INTEGRATION_TOKEN"] = "integration-test-token-with-at-least-32-chars"

from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402

from app.db.database import engine  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def cleanup_test_storage() -> Iterator[None]:
    yield
    engine.dispose()
    shutil.rmtree(TEST_UPLOAD_ROOT, ignore_errors=True)


@pytest.fixture
def client() -> Iterator[TestClient]:
    SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)
    shutil.rmtree(TEST_UPLOAD_ROOT, ignore_errors=True)
    TEST_UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)

    with TestClient(app, base_url=TEST_ORIGIN) as test_client:
        test_client.headers.update({"Origin": TEST_ORIGIN})
        yield test_client


@pytest.fixture
def authenticated_client(client: TestClient) -> TestClient:
    response = client.post(
        "/api/auth/login",
        json={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD},
    )
    assert response.status_code == 200
    return client


@pytest.fixture
def pdf_bytes() -> bytes:
    return b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"


def _office_zip(prefix: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types />")
        archive.writestr(f"{prefix}/document.xml", "<document />")
    return buffer.getvalue()


@pytest.fixture
def docx_bytes() -> bytes:
    return _office_zip("word")


@pytest.fixture
def xlsx_bytes() -> bytes:
    return _office_zip("xl")


@pytest.fixture
def submit_request(
    client: TestClient,
    pdf_bytes: bytes,
) -> Callable[..., Any]:
    def submit(**overrides: Any):
        data: dict[str, str] = {
            "nama_lengkap": "Pemohon Uji",
            "nik": "1234567890123456",
            "alamat": "Jalan Pengujian Nomor 1",
            "pekerjaan": "Peneliti",
            "no_telpon": "081234567890",
            "email": "pemohon@example.com",
            "rincian_informasi": "Rincian informasi publik yang dibutuhkan",
            "tujuan_penggunaan": "Untuk informasi pribadi keluarga",
            "cara_memperoleh": "salinan",
            "cara_mendapatkan_salinan": "email",
        }
        ktp = overrides.pop(
            "ktp",
            ("ktp.pdf", pdf_bytes, "application/pdf"),
        )
        tor = overrides.pop("tor", None)
        data.update(overrides)
        files: dict[str, tuple[str, bytes, str]] = {"ktp": ktp}
        if tor is not None:
            files["tor"] = tor
        return client.post("/api/public/permohonan", data=data, files=files)

    return submit


@pytest.fixture
def submit_objection(
    client: TestClient,
    submit_request,
    pdf_bytes: bytes,
) -> Callable[..., Any]:
    def submit(*, request_response=None, with_file: bool = False, **overrides: Any):
        original = request_response or submit_request()
        assert original.status_code == 201
        data: dict[str, Any] = {
            "nama_lengkap": "Pemohon Uji",
            "alamat": "Jalan Pengujian Nomor 1",
            "no_telpon": "081234567890",
            "email": "pemohon@example.com",
            "nomor_permohonan": original.json()["ticket_number"],
            "jenis_keberatan": "Tidak ditanggapinya permintaan informasi",
            "alasan_keberatan": "Permohonan belum memperoleh tanggapan yang diperlukan.",
            "kasus_posisi": "Permohonan telah diajukan dan batas waktu layanan telah berlalu.",
            "pernyataan_disetujui": "true",
        }
        file_pendukung = overrides.pop("file_pendukung", None)
        file_ktp = overrides.pop("file_ktp", None)
        data.update(overrides)
        files = None
        if with_file or file_pendukung is not None or file_ktp is not None:
            files = {}
            if with_file or file_pendukung is not None:
                files["file_pendukung"] = file_pendukung or (
                    "pendukung.pdf",
                    pdf_bytes,
                    "application/pdf",
                )
            if file_ktp is not None:
                files["file_ktp"] = file_ktp
        return client.post("/api/public/keberatan", data=data, files=files)

    return submit
