"""One-off migration from the legacy chatbot database to conventional PPID.

The source database and upload directory are read-only. By default the script
runs as a dry-run; an explicit ``--apply`` is required to commit data and copy
files. The target must already be on the repository's current Alembic head and
must be empty.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import mimetypes
import os
import re
import shutil
import sys
import unicodedata
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
from dotenv import load_dotenv
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row, tuple_row

PROJECT_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(PROJECT_ROOT / ".env.local", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)

LOGGER = logging.getLogger("legacy_migration")
ROMAN_MONTHS = (
    "",
    "I",
    "II",
    "III",
    "IV",
    "V",
    "VI",
    "VII",
    "VIII",
    "IX",
    "X",
    "XI",
    "XII",
)
JAKARTA_TZ = ZoneInfo("Asia/Jakarta")
STATUS_MAP = {
    "pending": "pending",
    "diproses": "pending",
    "approved": "approved",
    "selesai": "approved",
    "rejected": "rejected",
    "ditolak": "rejected",
}
SECURE_SSL_MODES = {"require", "verify-ca", "verify-full"}
FILE_RULES = {
    "ktp": {
        ".jpg": ("image/jpeg", 5 * 1024 * 1024),
        ".jpeg": ("image/jpeg", 5 * 1024 * 1024),
        ".png": ("image/png", 5 * 1024 * 1024),
        ".pdf": ("application/pdf", 5 * 1024 * 1024),
    },
    "tor": {
        ".pdf": ("application/pdf", 10 * 1024 * 1024),
        ".doc": ("application/msword", 10 * 1024 * 1024),
        ".docx": (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            10 * 1024 * 1024,
        ),
    },
}
TARGET_TABLES = (
    "users",
    "permohonan_informasi",
    "berkas_dokumen",
    "keberatan_informasi",
    "berkas_keberatan",
)


class MigrationError(RuntimeError):
    """Raised when migration safety or validation checks fail."""


def redact_sensitive(value: object) -> str:
    """Keep migration diagnostics useful without printing a possible NIK."""
    return re.sub(r"(?<!\d)\d{16}(?!\d)", "[NIK DISEMBUNYIKAN]", str(value))


def database_dsn(url: str, *, require_ssl: bool = False) -> str:
    """Convert an SQLAlchemy URL to libpq and secure target connections."""
    normalized = url.replace("postgresql+psycopg://", "postgresql://", 1)
    if not require_ssl:
        return normalized
    try:
        parameters = conninfo_to_dict(normalized)
    except Exception as exc:
        raise MigrationError("Target database URL PostgreSQL tidak valid") from exc
    sslmode = parameters.get("sslmode")
    if sslmode and sslmode not in SECURE_SSL_MODES:
        raise MigrationError(
            "Target database wajib memakai sslmode=require, verify-ca, atau verify-full"
        )
    parameters["sslmode"] = sslmode or "require"
    return make_conninfo(**parameters)


def database_identity(connection: psycopg.Connection[Any]) -> tuple[str, str, int]:
    """Return a server-side identity so URL aliases cannot bypass source safety."""
    with connection.cursor(row_factory=tuple_row) as cursor:
        cursor.execute(
            """
            SELECT current_database(),
                   COALESCE(inet_server_addr()::text, ''),
                   COALESCE(inet_server_port(), 0)
            """
        )
        database, address, port = cursor.fetchone()
    return str(database), str(address), int(port)


def target_dsn_from_environment() -> str | None:
    if direct_url := os.getenv("DATABASE_MIGRATION_URL") or os.getenv("DATABASE_URL"):
        return database_dsn(direct_url, require_ssl=True)
    values = {
        "host": os.getenv("POSTGRES_HOST"),
        "port": os.getenv("POSTGRES_PORT", "5432"),
        "dbname": os.getenv("POSTGRES_DB"),
        "user": os.getenv("POSTGRES_USER"),
        "password": os.getenv("POSTGRES_PASSWORD"),
        "sslmode": os.getenv("DATABASE_SSLMODE", "require"),
    }
    if any(not value for value in values.values()):
        return None
    return make_conninfo(**values)


def aware(value: datetime | None, fallback: datetime | None = None) -> datetime:
    result = value or fallback or datetime.now(timezone.utc)
    if result.tzinfo is None:
        return result.replace(tzinfo=timezone.utc)
    return result.astimezone(timezone.utc)


def ticket_number(request_id: int, created_at: datetime) -> str:
    created = aware(created_at).astimezone(JAKARTA_TZ)
    return f"{request_id:03d}/PPID/{ROMAN_MONTHS[created.month]}/{created.year}"


def safe_filename(value: str) -> str:
    name = Path((value or "dokumen").replace("\\", "/")).name
    name = unicodedata.normalize("NFKC", name)
    name = re.sub(r"[^A-Za-z0-9._ -]", "_", name).strip(" .")
    if not name or name in {".", ".."}:
        raise MigrationError("Nama file legacy tidak aman")
    stem = Path(name).stem[:180].rstrip(" .") or "dokumen"
    return f"{stem}{Path(name).suffix.lower()}"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def find_source_file(stored_path: str, source_root: Path) -> Path:
    raw = (stored_path or "").replace("\\", "/").strip()
    if not raw:
        raise MigrationError("Metadata file tidak memiliki path_file")

    source_root = source_root.resolve()
    candidates: list[Path] = []
    raw_path = Path(raw)
    posix_parts = [
        part for part in PurePosixPath(raw).parts if part not in ("", ".", "/")
    ]
    if ".." in posix_parts:
        raise MigrationError(f"Path traversal ditolak: {stored_path!r}")

    if raw_path.is_absolute():
        candidates.append(raw_path.resolve())
    else:
        candidates.append((source_root / Path(*posix_parts)).resolve())

    # Container deployments stored absolute paths such as
    # /app/uploads/applications/42/file.pdf. The migration mounts that old
    # upload root at a new location, so safely rebase only the suffix after the
    # final `uploads` segment. This also handles Windows drive paths after slash
    # normalization when the migration runs on Linux.
    lowered_parts = [part.lower() for part in posix_parts]
    upload_indexes = [
        index for index, part in enumerate(lowered_parts) if part == "uploads"
    ]
    if upload_indexes:
        suffix = posix_parts[upload_indexes[-1] + 1 :]
        if suffix:
            candidates.append((source_root / Path(*suffix)).resolve())
    elif "applications" in lowered_parts:
        app_index = lowered_parts.index("applications")
        candidates.append((source_root / Path(*posix_parts[app_index:])).resolve())

    for candidate in candidates:
        if is_within(candidate, source_root) and candidate.is_file():
            return candidate
    raise MigrationError(f"File legacy tidak ditemukan di dalam source root: {stored_path!r}")


def validate_signature(path: Path, extension: str) -> None:
    with path.open("rb") as handle:
        header = handle.read(8)
    valid = {
        ".pdf": header.startswith(b"%PDF-"),
        ".jpg": header.startswith(b"\xff\xd8\xff"),
        ".jpeg": header.startswith(b"\xff\xd8\xff"),
        ".png": header.startswith(b"\x89PNG\r\n\x1a\n"),
        ".doc": header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
    }
    if extension == ".docx":
        try:
            with zipfile.ZipFile(path) as archive:
                valid[extension] = any(name.startswith("word/") for name in archive.namelist())
        except zipfile.BadZipFile:
            valid[extension] = False
    if not valid.get(extension, False):
        raise MigrationError(f"Signature file tidak sesuai ekstensi {extension}: {path}")


def normalize_kind(value: str) -> str | None:
    normalized = (value or "").strip().lower().replace(" ", "")
    if normalized in {"ktp", "kartu_identitas", "kartuidentitas"}:
        return "ktp"
    if normalized in {"tor", "kak", "proposal", "dokumen_pendukung", "dokumenpendukung"}:
        return "tor"
    return None


def validate_text_lengths(row: dict[str, Any]) -> None:
    limits = {
        "nama_lengkap": 255,
        "nik": 16,
        "pekerjaan": 255,
        "no_telpon": 30,
        "email": 255,
        "cara_memperoleh": 100,
        "cara_mendapatkan_salinan": 100,
    }
    for key, limit in limits.items():
        value = str(row.get(key) or "")
        if not value:
            raise MigrationError(f"Permohonan {row['id_permohonan']} tidak memiliki {key}")
        if len(value) > limit:
            raise MigrationError(
                f"Permohonan {row['id_permohonan']}: {key} melebihi {limit} karakter"
            )
    if not re.fullmatch(r"\d{16}", str(row["nik"])):
        raise MigrationError(
            f"Permohonan {row['id_permohonan']}: NIK legacy harus tepat 16 digit"
        )


def assert_target_ready(connection: psycopg.Connection[Any]) -> None:
    with connection.cursor() as cursor:
        cursor.execute("SELECT to_regclass('public.alembic_version')")
        if cursor.fetchone()[0] is None:
            raise MigrationError("Target belum memiliki metadata Alembic")
        cursor.execute("SELECT version_num FROM alembic_version")
        revisions = {row[0] for row in cursor.fetchall()}
        if revisions != {"20260722_03"}:
            raise MigrationError(
                "Target harus berada tepat pada revision Alembic 20260722_03"
            )
        for table in TARGET_TABLES:
            cursor.execute("SELECT to_regclass(%s)", (f"public.{table}",))
            if cursor.fetchone()[0] is None:
                raise MigrationError(
                    f"Tabel target {table!r} tidak ada; jalankan 'alembic upgrade head'"
                )
            cursor.execute(f'SELECT count(*) FROM "{table}"')
            if cursor.fetchone()[0] != 0:
                raise MigrationError(
                    f"Target harus kosong; tabel {table!r} sudah berisi data"
                )


def read_legacy(connection: psycopg.Connection[Any]) -> dict[str, list[dict[str, Any]]]:
    with connection.cursor() as cursor:
        cursor.execute('SELECT id, username, hashed_password FROM "user" ORDER BY id')
        users = list(cursor.fetchall())

        cursor.execute(
            """
            SELECT id_permohonan, nama_lengkap, nik, alamat, pekerjaan,
                   no_telpon, email, rincian_informasi, tujuan_penggunaan,
                   cara_memperoleh, cara_mendapatkan_salinan,
                   status_permohonan, created_at, updated_at
            FROM permohonaninformasi
            ORDER BY id_permohonan
            """
        )
        requests = list(cursor.fetchall())

        cursor.execute(
            """
            SELECT id_berkas, id_permohonan, jenis_berkas, nama_file_asli,
                   path_file, tipe_mime, ukuran_file, uploaded_at
            FROM berkasdokumen
            ORDER BY id_permohonan, lower(jenis_berkas),
                     uploaded_at DESC NULLS LAST, id_berkas DESC
            """
        )
        files = list(cursor.fetchall())

    return {
        "users": users,
        "requests": requests,
        "files": files,
    }


def transform_legacy(
    legacy: dict[str, list[dict[str, Any]]],
    source_upload_root: Path,
    target_upload_root: Path,
) -> tuple[dict[str, list[dict[str, Any]]], list[str]]:
    warnings: list[str] = []
    now = datetime.now(timezone.utc)
    users = [
        {
            "id": row["id"],
            "username": row["username"],
            "hashed_password": row["hashed_password"],
            "created_at": now,
        }
        for row in legacy["users"]
    ]

    requests: list[dict[str, Any]] = []
    request_ids: set[int] = set()
    for row in legacy["requests"]:
        validate_text_lengths(row)
        request_id = row["id_permohonan"]
        request_ids.add(request_id)
        created = aware(row["created_at"])
        raw_status = str(row.get("status_permohonan") or "").strip().lower()
        status = STATUS_MAP.get(raw_status)
        if status is None:
            status = "pending"
            warnings.append(
                f"Status {raw_status!r} pada permohonan {request_id} dipetakan ke pending"
            )
        updated = aware(row.get("updated_at"), created)
        requests.append(
            {
                "id": request_id,
                "ticket_number": ticket_number(request_id, created),
                "nama_lengkap": row["nama_lengkap"],
                "nik": row["nik"],
                "alamat": row["alamat"],
                "pekerjaan": row["pekerjaan"],
                "no_telpon": row["no_telpon"],
                "email": row["email"],
                "rincian_informasi": row["rincian_informasi"],
                "tujuan_penggunaan": row["tujuan_penggunaan"],
                "cara_memperoleh": row["cara_memperoleh"],
                "cara_mendapatkan_salinan": row["cara_mendapatkan_salinan"],
                "status": status,
                "admin_response": None,
                "rejection_reason": None,
                "processed_at": updated if status != "pending" else None,
                "processed_by_user_id": None,
                "created_at": created,
                "updated_at": updated,
            }
        )

    files: list[dict[str, Any]] = []
    selected_rows: dict[tuple[int, str], tuple[dict[str, Any], str]] = {}
    for row in legacy["files"]:
        kind = normalize_kind(row.get("jenis_berkas"))
        if kind is None:
            warnings.append(f"Berkas legacy {row['id_berkas']} bukan KTP/ToR dan dilewati")
            continue
        key = (row["id_permohonan"], kind)
        previous = selected_rows.get(key)
        if previous is None:
            selected_rows[key] = (row, kind)
            continue
        previous_row = previous[0]
        current_uploaded = row.get("uploaded_at")
        previous_uploaded = previous_row.get("uploaded_at")
        current_order = (
            aware(current_uploaded).timestamp() if current_uploaded else 0,
            row["id_berkas"],
        )
        previous_order = (
            aware(previous_uploaded).timestamp() if previous_uploaded else 0,
            previous_row["id_berkas"],
        )
        if current_order > previous_order:
            warnings.append(
                f"Berkas legacy duplikat {previous_row['id_berkas']} dilewati; "
                f"versi terbaru {kind} dipakai"
            )
            selected_rows[key] = (row, kind)
        else:
            warnings.append(
                f"Berkas legacy duplikat {row['id_berkas']} dilewati; "
                f"versi terbaru {kind} dipakai"
            )

    for row, kind in sorted(
        selected_rows.values(), key=lambda item: (item[0]["id_permohonan"], item[1])
    ):
        if row["id_permohonan"] not in request_ids:
            raise MigrationError(f"Berkas {row['id_berkas']} mengacu ke permohonan yang tidak ada")

        display_name = safe_filename(row.get("nama_file_asli") or "dokumen")
        extension = Path(display_name).suffix.lower()
        rule = FILE_RULES[kind].get(extension)
        if rule is None:
            raise MigrationError(
                f"Ekstensi {extension!r} berkas {row['id_berkas']} tidak diizinkan untuk {kind}"
            )
        expected_mime, max_size = rule
        recorded_mime = str(row.get("tipe_mime") or "").split(";", 1)[0].strip().lower()
        if recorded_mime != expected_mime:
            guessed_mime = mimetypes.guess_type(display_name)[0]
            raise MigrationError(
                f"MIME berkas {row['id_berkas']} tidak sesuai: "
                f"metadata={recorded_mime!r}, ekstensi={guessed_mime!r}"
            )

        source = find_source_file(row["path_file"], source_upload_root)
        actual_size = source.stat().st_size
        if actual_size > max_size:
            raise MigrationError(f"Berkas {row['id_berkas']} melebihi batas {max_size} byte")
        if actual_size != row.get("ukuran_file"):
            warnings.append(
                f"Ukuran metadata berkas {row['id_berkas']} dikoreksi menjadi {actual_size} byte"
            )
        validate_signature(source, extension)

        token = uuid.uuid5(uuid.NAMESPACE_URL, f"legacy-berkas:{row['id_berkas']}").hex[:8]
        stored_name = f"{kind}_{token}_{display_name}"
        storage_path = PurePosixPath(
            "applications", str(row["id_permohonan"]), stored_name
        ).as_posix()
        destination = (target_upload_root / Path(*PurePosixPath(storage_path).parts)).resolve()
        if not is_within(destination, target_upload_root.resolve()):
            raise MigrationError(f"Target file keluar dari upload root: {storage_path}")
        if destination.exists() and sha256(destination) != sha256(source):
            raise MigrationError(f"Target file sudah ada dengan konten berbeda: {destination}")

        files.append(
            {
                "id": row["id_berkas"],
                "permohonan_id": row["id_permohonan"],
                "jenis_berkas": kind,
                "nama_file_asli": display_name,
                "storage_path": storage_path,
                "tipe_mime": expected_mime,
                "ukuran_file": actual_size,
                "uploaded_at": aware(row.get("uploaded_at")),
                "source": source,
                "destination": destination,
            }
        )

    return {
        "users": users,
        "requests": requests,
        "files": files,
    }, warnings


def insert_target(connection: psycopg.Connection[Any], data: dict[str, list[dict[str, Any]]]) -> None:
    with connection.cursor() as cursor:
        cursor.executemany(
            """
            INSERT INTO users (id, username, hashed_password, created_at)
            VALUES (%(id)s, %(username)s, %(hashed_password)s, %(created_at)s)
            """,
            data["users"],
        )
        cursor.executemany(
            """
            INSERT INTO permohonan_informasi
                (id, ticket_number, nama_lengkap, nik, alamat, pekerjaan,
                 no_telpon, email, rincian_informasi, tujuan_penggunaan,
                 cara_memperoleh, cara_mendapatkan_salinan, status,
                 admin_response, rejection_reason, processed_at,
                 processed_by_user_id, created_at, updated_at)
            VALUES
                (%(id)s, %(ticket_number)s, %(nama_lengkap)s, %(nik)s,
                 %(alamat)s, %(pekerjaan)s, %(no_telpon)s, %(email)s,
                 %(rincian_informasi)s, %(tujuan_penggunaan)s,
                 %(cara_memperoleh)s, %(cara_mendapatkan_salinan)s,
                 %(status)s, %(admin_response)s, %(rejection_reason)s,
                 %(processed_at)s, %(processed_by_user_id)s, %(created_at)s,
                 %(updated_at)s)
            """,
            data["requests"],
        )
        file_rows = [
            {key: value for key, value in row.items() if key not in {"source", "destination"}}
            for row in data["files"]
        ]
        cursor.executemany(
            """
            INSERT INTO berkas_dokumen
                (id, permohonan_id, jenis_berkas, nama_file_asli,
                 storage_path, tipe_mime, ukuran_file, uploaded_at)
            VALUES
                (%(id)s, %(permohonan_id)s, %(jenis_berkas)s,
                 %(nama_file_asli)s, %(storage_path)s, %(tipe_mime)s,
                 %(ukuran_file)s, %(uploaded_at)s)
            """,
            file_rows,
        )
        for table in TARGET_TABLES:
            cursor.execute(
                f"""
                SELECT setval(
                    pg_get_serial_sequence('{table}', 'id'),
                    COALESCE(MAX(id), 1),
                    EXISTS (SELECT 1 FROM {table})
                )
                FROM {table}
                """
            )


def verify_target_counts(
    connection: psycopg.Connection[Any], data: dict[str, list[dict[str, Any]]]
) -> None:
    expected = {
        "users": len(data["users"]),
        "permohonan_informasi": len(data["requests"]),
        "berkas_dokumen": len(data["files"]),
        "keberatan_informasi": 0,
        "berkas_keberatan": 0,
    }
    with connection.cursor() as cursor:
        for table, expected_count in expected.items():
            cursor.execute(f'SELECT count(*) FROM "{table}"')
            actual_count = cursor.fetchone()[0]
            if actual_count != expected_count:
                raise MigrationError(
                    f"Verifikasi target {table} gagal: {actual_count} != {expected_count}"
                )


def copy_files(files: list[dict[str, Any]], created: list[Path]) -> None:
    for row in files:
        destination: Path = row["destination"]
        if destination.exists():
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        created.append(destination)
        shutil.copy2(row["source"], destination)
        if sha256(destination) != sha256(row["source"]):
            raise MigrationError(f"Checksum file target tidak cocok: {destination}")


def cleanup_new_files(paths: list[Path]) -> None:
    for path in reversed(paths):
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            LOGGER.error(
                "Tidak dapat membersihkan file target baru: %s",
                redact_sensitive(exc),
            )


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--legacy-database-url", default=os.getenv("LEGACY_DATABASE_URL")
    )
    parser.add_argument("--target-database-url", default=target_dsn_from_environment())
    parser.add_argument("--legacy-upload-dir", type=Path, required=True)
    parser.add_argument(
        "--target-upload-dir",
        type=Path,
        default=Path(os.getenv("UPLOAD_DIR", "uploads")),
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Validasi lalu rollback (default)")
    mode.add_argument("--apply", action="store_true", help="Commit dan salin file")
    parser.add_argument("--report", type=Path, help="Tulis ringkasan JSON non-sensitif")
    args = parser.parse_args(argv)
    if not args.legacy_database_url or not args.target_database_url:
        parser.error("legacy dan target database URL wajib diberikan")
    if database_dsn(args.legacy_database_url) == database_dsn(args.target_database_url):
        parser.error("database legacy dan target harus berbeda")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    dry_run = not args.apply
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    created_files: list[Path] = []
    committed = False

    try:
        with psycopg.connect(
            database_dsn(args.legacy_database_url), row_factory=dict_row
        ) as source, psycopg.connect(
            database_dsn(args.target_database_url, require_ssl=True)
        ) as target:
            source.execute("SET TRANSACTION READ ONLY")
            if database_identity(source) == database_identity(target):
                raise MigrationError("Database legacy dan target harus berbeda")
            assert_target_ready(target)
            legacy = read_legacy(source)
            transformed, warnings = transform_legacy(
                legacy,
                args.legacy_upload_dir.resolve(),
                args.target_upload_dir.resolve(),
            )
            if not dry_run:
                copy_files(transformed["files"], created_files)
            insert_target(target, transformed)
            verify_target_counts(target, transformed)

            summary = {
                "mode": "dry-run" if dry_run else "apply",
                "users": len(transformed["users"]),
                "requests": len(transformed["requests"]),
                "files": len(transformed["files"]),
                "warnings": warnings,
                "legacy_source_modified": False,
            }
            if dry_run:
                target.rollback()
            else:
                target.commit()
                committed = True
            rendered = json.dumps(summary, ensure_ascii=False, indent=2)
            print(rendered)
            if args.report:
                args.report.parent.mkdir(parents=True, exist_ok=True)
                args.report.write_text(rendered + "\n", encoding="utf-8")
            return 0
    except Exception as exc:
        if committed:
            LOGGER.error(
                "Data dan file sudah berhasil dikomit, tetapi langkah pelaporan gagal: %s",
                redact_sensitive(exc),
            )
            return 2
        cleanup_new_files(created_files)
        LOGGER.error("Migrasi dibatalkan: %s", redact_sensitive(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
