"""Prove ppid_app is isolated to the dedicated ppid schema (live database).

Skipped unless PPID_SCHEMA_ISOLATION_TEST=true and the POSTGRES_* runtime
credentials for the least-privileged ppid_app role are present in the
environment. Run from systems/ppid/api with:

    set -a && source ../.env && set +a
    PPID_SCHEMA_ISOLATION_TEST=true .venv/bin/python -m pytest \
        tests/test_schema_isolation.py -v
"""

from __future__ import annotations

import os
from collections.abc import Iterator

import psycopg
import pytest

PPID_TABLES = (
    "users",
    "permohonan_informasi",
    "berkas_dokumen",
    "keberatan_informasi",
    "berkas_keberatan",
    "integration_idempotency",
    "alembic_version",
)

REQUIRED_ENV = ("POSTGRES_HOST", "POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD")


def _runtime_dsn() -> str | None:
    if os.getenv("PPID_SCHEMA_ISOLATION_TEST") != "true":
        return None
    values = {key: os.getenv(key) for key in REQUIRED_ENV}
    if any(not value for value in values.values()):
        return None
    if not values["POSTGRES_USER"].startswith("ppid_app"):
        return None
    return (
        f"host={values['POSTGRES_HOST']} "
        f"port={os.getenv('POSTGRES_PORT', '5432')} "
        f"dbname={values['POSTGRES_DB']} "
        f"user={values['POSTGRES_USER']} "
        f"password={values['POSTGRES_PASSWORD']} "
        f"sslmode={os.getenv('DATABASE_SSLMODE', 'require')}"
    )


@pytest.fixture
def ppid_app_connection() -> Iterator[psycopg.Connection]:
    dsn = _runtime_dsn()
    if dsn is None:
        pytest.skip(
            "Set PPID_SCHEMA_ISOLATION_TEST=true dan kredensial POSTGRES_* "
            "milik role ppid_app untuk menjalankan test isolasi schema"
        )
    connection = psycopg.connect(dsn)
    yield connection
    connection.close()


def test_runtime_role_search_path_is_ppid(ppid_app_connection) -> None:
    row = ppid_app_connection.execute("SHOW search_path").fetchone()
    assert row[0] == "ppid"


def test_ppid_tables_only_exist_in_ppid_schema(ppid_app_connection) -> None:
    for name in PPID_TABLES:
        legacy = ppid_app_connection.execute(
            "SELECT to_regclass(%s)", (f"public.{name}",)
        ).fetchone()
        assert legacy[0] is None, f"public.{name} masih ada"
        moved = ppid_app_connection.execute(
            "SELECT to_regclass(%s)", (f"ppid.{name}",)
        ).fetchone()
        assert moved[0] is not None, f"ppid.{name} tidak ditemukan"


def test_no_grants_in_public_schema(ppid_app_connection) -> None:
    rows = ppid_app_connection.execute(
        """
        SELECT table_name, privilege_type
        FROM information_schema.role_table_grants
        WHERE grantee = 'ppid_app' AND table_schema = 'public'
        """
    ).fetchall()
    assert rows == []


def test_users_round_trip_matches_grant_matrix(ppid_app_connection) -> None:
    # users grants are SELECT/INSERT only; the rolled-back transaction keeps
    # the probe row out of the live table.
    ppid_app_connection.execute(
        "INSERT INTO ppid.users (username, hashed_password) "
        "VALUES ('isolation-probe', 'not-a-real-hash')"
    )
    row = ppid_app_connection.execute(
        "SELECT count(*) FROM ppid.users WHERE username = 'isolation-probe'"
    ).fetchone()
    assert row[0] == 1
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        ppid_app_connection.execute(
            "UPDATE ppid.users SET hashed_password = 'x' "
            "WHERE username = 'isolation-probe'"
        )
    ppid_app_connection.rollback()
