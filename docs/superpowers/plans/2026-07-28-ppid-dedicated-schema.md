# PPID Dedicated Schema Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every PPID database object from the shared `public` schema of Supabase project `mugmiizchsoknjxvbjxk` into a dedicated `ppid` schema in the same database, with zero application code changes.

**Architecture:** Rewrite the five Alembic revisions in place (drop & recreate is approved — no live data exists), retarget all hardening (RLS, policies, GRANTs, REVOKEs, default privileges) from `public` to `ppid`, move `alembic_version` via `version_table_schema="ppid"`, resolve unqualified runtime table names through `ALTER ROLE ppid_app SET search_path = ppid`, and drop legacy `public` objects with a guarded one-shot reset script.

**Tech Stack:** Python 3, Alembic 1.17, SQLAlchemy 2.0, SQLModel, psycopg 3, pytest, Docker Compose, hosted Supabase Postgres (Supavisor session pooler).

**Source spec:** `docs/superpowers/specs/2026-07-28-ppid-dedicated-schema-design.md` (approved). Read it before starting.

---

## File Structure

| File | Responsibility |
|---|---|
| `systems/ppid/api/alembic/versions/20260720_01_conventional_ppid_baseline.py` | Create `ppid` schema + baseline tables in it |
| `systems/ppid/api/alembic/versions/20260721_02_supabase_hardening.py` | RLS/policies/GRANTs/REVOKEs in `ppid`; `search_path` on `ppid_app` |
| `systems/ppid/api/alembic/versions/20260722_03_service_focused_portal.py` | Keberatan tables in `ppid`; drop `ppid.public_information` |
| `systems/ppid/api/alembic/versions/20260723_04_ppid_integration_idempotency.py` | `integration_idempotency` in `ppid` |
| `systems/ppid/api/alembic/versions/20260727_05_integration_idempotency_hardening.py` | Idempotency hardening in `ppid` |
| `systems/ppid/api/alembic/env.py` | `version_table_schema="ppid"` + schema pre-creation |
| `systems/ppid/api/scripts/reset_ppid_schema.py` | Guarded drop of legacy `public` PPID objects |
| `systems/ppid/api/tests/test_reset_ppid_schema.py` | Unit tests for the reset script (faked psycopg) |
| `systems/ppid/api/tests/test_schema_isolation.py` | Live isolation proof, runs as `ppid_app`, skipped by default |
| `README.md` | Migration Ownership + Security Boundary sections |
| `systems/ppid/README.md` | Reset/rebuild procedure + `schema="ppid"` rule |

Out of scope (verified against spec §3.2): `systems/ppid/api/app/models/*` keep plain `__tablename__` with no schema — `search_path` resolves them. `systems/ppid/api/scripts/provision_supabase_role.py` unchanged (the `ppid_app` role is not dropped). No changes to `ppid-mcp-server`, `ppid-web`, contracts, or any secret values.

---

### Task 1: Guarded reset script `reset_ppid_schema.py`

**Files:**
- Create: `systems/ppid/api/tests/test_reset_ppid_schema.py`
- Create: `systems/ppid/api/scripts/reset_ppid_schema.py`

The script drops only the explicitly named legacy PPID tables in `public` (children first, `IF EXISTS`), never a blanket `DROP SCHEMA`. It aborts unless `PPID_SCHEMA_RESET_CONFIRMED=true`, unless connected through the owner `DATABASE_MIGRATION_URL`, and if any named object is not an ordinary table. It reuses `database_dsn()` from `scripts/migrate_legacy.py` (same pattern as `scripts/provision_supabase_role.py`).

- [ ] **Step 1: Write the failing tests**

Create `systems/ppid/api/tests/test_reset_ppid_schema.py`:

```python
"""Unit tests for the guarded legacy-public-schema reset script."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from scripts import reset_ppid_schema
from scripts.reset_ppid_schema import CONFIRM_FLAG, LEGACY_TABLES, ResetError


class _FakeCursor:
    def __init__(self, connection: "_FakeConnection") -> None:
        self._connection = connection
        self._result: list = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def execute(self, query: str, params: tuple | None = None) -> None:
        self._connection.executed.append((query, params))
        self._result = self._connection.responder(query, params)

    def fetchone(self):
        return self._result[0] if self._result else None


class _FakeConnection:
    def __init__(self, responder) -> None:
        self.responder = responder
        self.executed: list[tuple[str, tuple | None]] = []
        self.committed = False

    def __enter__(self) -> "_FakeConnection":
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def commit(self) -> None:
        self.committed = True


OWNER_SETTINGS = SimpleNamespace(
    DATABASE_MIGRATION_URL="postgresql://owner:secret@db.example.com/postgres?sslmode=require",
    database_connection_url=lambda *, migration=False: (
        "postgresql+psycopg://owner:secret@db.example.com/postgres?sslmode=require"
    ),
)


def _responder(current_user: str = "postgres", existing: set[str] | None = None,
               relkinds: dict[str, str] | None = None):
    existing = existing if existing is not None else set(LEGACY_TABLES)
    relkinds = relkinds or {}

    def respond(query: str, params: tuple | None) -> list:
        if "current_user" in query:
            return [(current_user,)]
        if "pg_class" in query:
            name = params[0]
            if name not in existing:
                return []
            return [(relkinds.get(name, "r"),)]
        return []

    return respond


def _patch(monkeypatch: pytest.MonkeyPatch, connection: _FakeConnection,
           settings: SimpleNamespace = OWNER_SETTINGS) -> None:
    monkeypatch.setenv(CONFIRM_FLAG, "true")
    monkeypatch.setattr(reset_ppid_schema, "settings", settings)
    monkeypatch.setattr(
        reset_ppid_schema.psycopg, "connect", lambda dsn: connection
    )


def test_requires_confirmation_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CONFIRM_FLAG, raising=False)
    with pytest.raises(ResetError, match=CONFIRM_FLAG):
        reset_ppid_schema.reset()


def test_main_aborts_without_confirmation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CONFIRM_FLAG, raising=False)
    assert reset_ppid_schema.main() == 1


def test_requires_owner_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(CONFIRM_FLAG, "true")
    monkeypatch.setattr(
        reset_ppid_schema,
        "settings",
        SimpleNamespace(DATABASE_MIGRATION_URL=None),
    )
    with pytest.raises(ResetError, match="DATABASE_MIGRATION_URL"):
        reset_ppid_schema.reset()


def test_refuses_ppid_app_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    connection = _FakeConnection(_responder(current_user="ppid_app"))
    _patch(monkeypatch, connection)
    with pytest.raises(ResetError, match="owner"):
        reset_ppid_schema.reset()
    assert not any("DROP TABLE" in query for query, _ in connection.executed)


def test_aborts_on_non_table_object(monkeypatch: pytest.MonkeyPatch) -> None:
    connection = _FakeConnection(_responder(relkinds={"users": "v"}))
    _patch(monkeypatch, connection)
    with pytest.raises(ResetError, match="bukan tabel biasa"):
        reset_ppid_schema.reset()
    assert not any("DROP TABLE" in query for query, _ in connection.executed)


def test_drops_only_existing_named_tables_in_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    existing = {"users", "permohonan_informasi", "alembic_version"}
    connection = _FakeConnection(_responder(existing=existing))
    _patch(monkeypatch, connection)

    dropped = reset_ppid_schema.reset()

    assert dropped == ["permohonan_informasi", "users", "alembic_version"]
    drops = [query for query, _ in connection.executed if "DROP TABLE" in query]
    assert drops == [
        'DROP TABLE IF EXISTS public."permohonan_informasi"',
        'DROP TABLE IF EXISTS public."users"',
        'DROP TABLE IF EXISTS public."alembic_version"',
    ]
    assert connection.committed


def test_main_success(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    connection = _FakeConnection(_responder())
    _patch(monkeypatch, connection)
    assert reset_ppid_schema.main() == 0
    assert "users" in capsys.readouterr().out
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd systems/ppid/api
python3 -m venv .venv
.venv/bin/pip install --disable-pip-version-check -r requirements-dev.txt
.venv/bin/python -m pytest tests/test_reset_ppid_schema.py -v
```

Expected: FAIL with `ModuleNotFoundError: No module named 'scripts.reset_ppid_schema'`

(If `.venv` already exists from a prior `npm run test:ppid-api`, skip the venv/pip lines.)

- [ ] **Step 3: Implement the reset script**

Create `systems/ppid/api/scripts/reset_ppid_schema.py`:

```python
"""Drop legacy PPID objects from the public schema before the ppid-schema rebuild.

Guarded one-shot reset: requires ``PPID_SCHEMA_RESET_CONFIRMED=true`` and the
owner ``DATABASE_MIGRATION_URL``. Only the explicitly named legacy PPID tables
are dropped, each with ``IF EXISTS``; a blanket ``DROP SCHEMA public`` is never
issued because Platform tables live in ``public`` too.
"""

from __future__ import annotations

import os

import psycopg

from app.core.config import settings
from scripts.migrate_legacy import database_dsn

CONFIRM_FLAG = "PPID_SCHEMA_RESET_CONFIRMED"

# Drop order respects foreign keys (children before parents). Every name is a
# PPID-owned table that previous Alembic heads created in schema public.
LEGACY_TABLES = (
    "berkas_dokumen",
    "berkas_keberatan",
    "keberatan_informasi",
    "integration_idempotency",
    "permohonan_informasi",
    "public_information",
    "users",
    "alembic_version",
)


class ResetError(RuntimeError):
    """Raised when a reset safety check fails."""


def require_confirmation() -> None:
    if os.getenv(CONFIRM_FLAG) != "true":
        raise ResetError(
            f"Setel {CONFIRM_FLAG}=true untuk menghapus objek PPID lama "
            "di schema public"
        )


def owner_dsn() -> str:
    if not settings.DATABASE_MIGRATION_URL:
        raise ResetError(
            "DATABASE_MIGRATION_URL owner wajib diatur untuk reset schema"
        )
    return database_dsn(
        settings.database_connection_url(migration=True), require_ssl=True
    )


def assert_named_tables(cursor) -> list[str]:
    """Return the legacy tables present in public; abort on anything unexpected."""
    existing: list[str] = []
    for name in LEGACY_TABLES:
        cursor.execute(
            """
            SELECT c.relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = %s
            """,
            (name,),
        )
        row = cursor.fetchone()
        if row is None:
            continue
        if row[0] != "r":
            raise ResetError(
                f"Objek public.{name} bukan tabel biasa (relkind={row[0]!r}); "
                "reset dibatalkan"
            )
        existing.append(name)
    return existing


def reset() -> list[str]:
    """Drop the legacy tables and return the names that were dropped."""
    require_confirmation()
    dsn = owner_dsn()
    with psycopg.connect(dsn) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_user")
            current_user = cursor.fetchone()[0]
            if current_user == "ppid_app":
                raise ResetError(
                    "Reset wajib memakai koneksi owner, bukan ppid_app"
                )
            existing = assert_named_tables(cursor)
            for name in existing:
                cursor.execute(f'DROP TABLE IF EXISTS public."{name}"')
        connection.commit()
    return existing


def main() -> int:
    try:
        dropped = reset()
    except Exception as exc:
        print(f"Reset schema PPID dibatalkan: {exc}")
        return 1
    if dropped:
        print("Objek legacy public dihapus: " + ", ".join(dropped))
    else:
        print("Tidak ada objek legacy PPID di schema public.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd systems/ppid/api
.venv/bin/python -m pytest tests/test_reset_ppid_schema.py -v
```

Expected: 7 PASS

- [ ] **Step 5: Run the full API suite as a regression check**

```bash
cd systems/ppid/api
.venv/bin/python -m pytest -q
```

Expected: all tests pass (the SQLite-backed suite is unaffected).

- [ ] **Step 6: Commit**

```bash
git add systems/ppid/api/scripts/reset_ppid_schema.py systems/ppid/api/tests/test_reset_ppid_schema.py
git commit -m "feat: add guarded PPID legacy schema reset script"
```

---

### Task 2: Schema isolation test (skipped by default)

**Files:**
- Create: `systems/ppid/api/tests/test_schema_isolation.py`

This test proves the security boundary on the live database by connecting as the least-privileged `ppid_app` role. It is skipped unless `PPID_SCHEMA_ISOLATION_TEST=true` and the runtime `POSTGRES_*` credentials are present, so the default SQLite suite stays green. It connects with psycopg directly (never through the app's engine, which conftest points at SQLite). The RED run (against the current `public`-schema state) and GREEN run (after the rebuild) are executed in Task 10.

- [ ] **Step 1: Write the isolation test**

Create `systems/ppid/api/tests/test_schema_isolation.py`:

```python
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
    if values["POSTGRES_USER"] != "ppid_app":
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
```

- [ ] **Step 2: Run the suite to verify the new test skips cleanly**

```bash
cd systems/ppid/api
.venv/bin/python -m pytest tests/test_schema_isolation.py -v
```

Expected: 4 SKIPPED (guard env var unset)

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/tests/test_schema_isolation.py
git commit -m "test: add live PPID schema isolation proof"
```

---

### Task 3: Rewrite revision `20260720_01` (baseline → `ppid` schema)

**Files:**
- Modify: `systems/ppid/api/alembic/versions/20260720_01_conventional_ppid_baseline.py`

- [ ] **Step 1: Rewrite the revision**

Replace the entire file content with:

```python
"""Conventional PPID schema baseline, created in the dedicated ppid schema.

Revision ID: 20260720_01
Revises:
Create Date: 2026-07-20
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = "20260720_01"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # alembic/env.py also creates the schema before Alembic materializes
    # ppid.alembic_version; repeating it here keeps offline SQL complete.
    op.execute("CREATE SCHEMA IF NOT EXISTS ppid")

    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("username", sa.String(length=100), nullable=False),
        sa.Column("hashed_password", sa.String(length=255), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        schema="ppid",
    )
    op.create_index("ix_users_username", "users", ["username"], unique=True, schema="ppid")

    op.create_table(
        "public_information",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("slug", sa.String(length=255), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("category", sa.String(length=100), nullable=False),
        sa.Column("source_url", sa.String(length=2048), nullable=True),
        sa.Column("author", sa.String(length=255), nullable=True),
        sa.Column(
            "published_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        schema="ppid",
    )
    op.create_index(
        "ix_public_information_slug", "public_information", ["slug"], unique=True, schema="ppid"
    )
    op.create_index(
        "ix_public_information_category", "public_information", ["category"], schema="ppid"
    )

    op.create_table(
        "permohonan_informasi",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("ticket_number", sa.String(length=50), nullable=False),
        sa.Column("nama_lengkap", sa.String(length=255), nullable=False),
        sa.Column("nik", sa.String(length=16), nullable=False),
        sa.Column("alamat", sa.Text(), nullable=False),
        sa.Column("pekerjaan", sa.String(length=255), nullable=False),
        sa.Column("no_telpon", sa.String(length=30), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("rincian_informasi", sa.Text(), nullable=False),
        sa.Column("tujuan_penggunaan", sa.Text(), nullable=False),
        sa.Column("cara_memperoleh", sa.String(length=100), nullable=False),
        sa.Column(
            "cara_mendapatkan_salinan", sa.String(length=100), nullable=False
        ),
        sa.Column(
            "status",
            sa.String(length=20),
            nullable=False,
            server_default="pending",
        ),
        sa.Column("admin_response", sa.Text(), nullable=True),
        sa.Column("rejection_reason", sa.Text(), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("processed_by_user_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')",
            name="ck_permohonan_status",
        ),
        sa.ForeignKeyConstraint(
            ["processed_by_user_id"],
            ["ppid.users.id"],
            name="fk_permohonan_processed_by_user",
            ondelete="SET NULL",
        ),
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_ticket_number",
        "permohonan_informasi",
        ["ticket_number"],
        unique=True,
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_nik", "permohonan_informasi", ["nik"], schema="ppid"
    )

    op.create_table(
        "berkas_dokumen",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("permohonan_id", sa.Integer(), nullable=False),
        sa.Column("jenis_berkas", sa.String(length=20), nullable=False),
        sa.Column("nama_file_asli", sa.String(length=255), nullable=False),
        sa.Column("storage_path", sa.String(length=1024), nullable=False),
        sa.Column("tipe_mime", sa.String(length=255), nullable=False),
        sa.Column("ukuran_file", sa.BigInteger(), nullable=False),
        sa.Column(
            "uploaded_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "jenis_berkas IN ('ktp', 'tor', 'result')", name="ck_berkas_jenis"
        ),
        sa.ForeignKeyConstraint(
            ["permohonan_id"],
            ["ppid.permohonan_informasi.id"],
            name="fk_berkas_permohonan",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "permohonan_id", "jenis_berkas", name="uq_berkas_permohonan_jenis"
        ),
        schema="ppid",
    )
    op.create_index(
        "ix_berkas_dokumen_permohonan_id",
        "berkas_dokumen",
        ["permohonan_id"],
        schema="ppid",
    )


def downgrade() -> None:
    # The ppid schema itself is left in place; alembic_version lives there.
    op.drop_index(
        "ix_berkas_dokumen_permohonan_id", table_name="berkas_dokumen", schema="ppid"
    )
    op.drop_table("berkas_dokumen", schema="ppid")
    op.drop_index(
        "ix_permohonan_informasi_nik", table_name="permohonan_informasi", schema="ppid"
    )
    op.drop_index(
        "ix_permohonan_informasi_ticket_number",
        table_name="permohonan_informasi",
        schema="ppid",
    )
    op.drop_table("permohonan_informasi", schema="ppid")
    op.drop_index(
        "ix_public_information_category", table_name="public_information", schema="ppid"
    )
    op.drop_index(
        "ix_public_information_slug", table_name="public_information", schema="ppid"
    )
    op.drop_table("public_information", schema="ppid")
    op.drop_index("ix_users_username", table_name="users", schema="ppid")
    op.drop_table("users", schema="ppid")
```

- [ ] **Step 2: Syntax-check the file**

```bash
cd systems/ppid/api
.venv/bin/python -m py_compile alembic/versions/20260720_01_conventional_ppid_baseline.py
```

Expected: no output, exit code 0

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/alembic/versions/20260720_01_conventional_ppid_baseline.py
git commit -m "refactor: create PPID baseline tables in dedicated ppid schema"
```

---

### Task 4: Rewrite revision `20260721_02` (hardening → `ppid` + `search_path`)

**Files:**
- Modify: `systems/ppid/api/alembic/versions/20260721_02_supabase_hardening.py`

- [ ] **Step 1: Rewrite the revision**

Replace the entire file content with:

```python
"""Harden the PPID schema for Supabase-hosted PostgreSQL, inside schema ppid.

Revision ID: 20260721_02
Revises: 20260720_01
Create Date: 2026-07-21
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20260721_02"
down_revision: str | None = "20260720_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

APP_TABLES = (
    "users",
    "public_information",
    "permohonan_informasi",
    "berkas_dokumen",
)


def upgrade() -> None:
    op.drop_index(
        "ix_public_information_category",
        table_name="public_information",
        schema="ppid",
    )
    op.drop_index(
        "ix_permohonan_informasi_nik",
        table_name="permohonan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_berkas_dokumen_permohonan_id",
        table_name="berkas_dokumen",
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_processed_by_user_id",
        "permohonan_informasi",
        ["processed_by_user_id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_created_id",
        "permohonan_informasi",
        ["created_at", "id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_status_created_id",
        "permohonan_informasi",
        ["status", "created_at", "id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_public_information_published_id",
        "public_information",
        ["published_at", "id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_public_information_category_published_id",
        "public_information",
        ["category", "published_at", "id"],
        unique=False,
        schema="ppid",
    )

    # Password provisioning is deliberately separate from Alembic. The role is
    # created NOLOGIN here so policies/grants remain source-controlled without
    # ever putting a credential in migration history.
    op.execute(
        """
        DO $ppid_role$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ppid_app') THEN
                CREATE ROLE ppid_app
                    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
                    NOINHERIT NOREPLICATION NOBYPASSRLS;
            END IF;
        END
        $ppid_role$;
        """
    )

    # Unqualified runtime queries must resolve into the ppid schema and never
    # into public, even accidentally.
    op.execute("ALTER ROLE ppid_app SET search_path = ppid")

    # The browser never talks to Supabase's Data API. Only the least-privileged
    # ppid_app backend role receives policies; anon/authenticated receive none.
    for table_name in (*APP_TABLES, "alembic_version"):
        op.execute(
            f"ALTER TABLE ppid.{table_name} ENABLE ROW LEVEL SECURITY"
        )

    # Alembic's internal version table must never be reachable through the
    # Data API. A restrictive deny policy keeps the intent explicit and avoids
    # leaving an RLS-enabled table without any policy.
    op.execute(
        "CREATE POLICY alembic_version_no_access "
        "ON ppid.alembic_version AS RESTRICTIVE FOR ALL TO PUBLIC "
        "USING (false) WITH CHECK (false)"
    )

    op.execute("GRANT USAGE ON SCHEMA ppid TO ppid_app")
    op.execute("GRANT SELECT, INSERT ON TABLE ppid.users TO ppid_app")
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "
        "ppid.public_information TO ppid_app"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE "
        "ppid.permohonan_informasi TO ppid_app"
    )
    op.execute(
        "GRANT SELECT, INSERT ON TABLE ppid.berkas_dokumen TO ppid_app"
    )
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE "
        "ppid.users_id_seq, ppid.public_information_id_seq, "
        "ppid.permohonan_informasi_id_seq, ppid.berkas_dokumen_id_seq "
        "TO ppid_app"
    )
    for table_name in APP_TABLES:
        op.execute(
            f"CREATE POLICY {table_name}_ppid_app_all ON ppid.{table_name} "
            "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
        )

    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "ppid.users, ppid.public_information, "
        "ppid.permohonan_informasi, ppid.berkas_dokumen, "
        "ppid.alembic_version FROM PUBLIC"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "ppid.users_id_seq, ppid.public_information_id_seq, "
        "ppid.permohonan_informasi_id_seq, ppid.berkas_dokumen_id_seq "
        "FROM PUBLIC"
    )

    # Standard PostgreSQL does not define Supabase's API roles. Keep the
    # migration portable by revoking them only when they exist.
    op.execute(
        """
        DO $ppid$
        DECLARE
            role_name text;
        BEGIN
            FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON TABLE '
                        'ppid.users, ppid.public_information, '
                        'ppid.permohonan_informasi, ppid.berkas_dokumen, '
                        'ppid.alembic_version FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON SEQUENCE '
                        'ppid.users_id_seq, ppid.public_information_id_seq, '
                        'ppid.permohonan_informasi_id_seq, ppid.berkas_dokumen_id_seq '
                        'FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'ALTER DEFAULT PRIVILEGES IN SCHEMA ppid '
                        'REVOKE ALL PRIVILEGES ON TABLES FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'ALTER DEFAULT PRIVILEGES IN SCHEMA ppid '
                        'REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I',
                        role_name
                    );
                END IF;
            END LOOP;
        END
        $ppid$;
        """
    )


def downgrade() -> None:
    # Privileges/default privileges remain revoked deliberately. Re-granting
    # broad Data API access during a downgrade could expose applicant data.
    op.execute(
        "DROP POLICY IF EXISTS alembic_version_no_access "
        "ON ppid.alembic_version"
    )
    for table_name in APP_TABLES:
        op.execute(
            f"DROP POLICY IF EXISTS {table_name}_ppid_app_all "
            f"ON ppid.{table_name}"
        )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "ppid.users, ppid.public_information, "
        "ppid.permohonan_informasi, ppid.berkas_dokumen FROM ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "ppid.users_id_seq, ppid.public_information_id_seq, "
        "ppid.permohonan_informasi_id_seq, ppid.berkas_dokumen_id_seq "
        "FROM ppid_app"
    )
    op.execute("REVOKE USAGE ON SCHEMA ppid FROM ppid_app")
    op.execute("ALTER ROLE ppid_app RESET search_path")

    for table_name in (*APP_TABLES, "alembic_version"):
        op.execute(
            f"ALTER TABLE ppid.{table_name} DISABLE ROW LEVEL SECURITY"
        )

    op.drop_index(
        "ix_public_information_category_published_id",
        table_name="public_information",
        schema="ppid",
    )
    op.drop_index(
        "ix_public_information_published_id",
        table_name="public_information",
        schema="ppid",
    )
    op.drop_index(
        "ix_permohonan_informasi_status_created_id",
        table_name="permohonan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_permohonan_informasi_created_id",
        table_name="permohonan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_permohonan_informasi_processed_by_user_id",
        table_name="permohonan_informasi",
        schema="ppid",
    )
    op.create_index(
        "ix_berkas_dokumen_permohonan_id",
        "berkas_dokumen",
        ["permohonan_id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_permohonan_informasi_nik",
        "permohonan_informasi",
        ["nik"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_public_information_category",
        "public_information",
        ["category"],
        unique=False,
        schema="ppid",
    )
```

- [ ] **Step 2: Syntax-check the file**

```bash
cd systems/ppid/api
.venv/bin/python -m py_compile alembic/versions/20260721_02_supabase_hardening.py
```

Expected: no output, exit code 0

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/alembic/versions/20260721_02_supabase_hardening.py
git commit -m "refactor: retarget PPID hardening to ppid schema with search_path"
```

---

### Task 5: Rewrite revision `20260722_03` (service-focused portal → `ppid`)

**Files:**
- Modify: `systems/ppid/api/alembic/versions/20260722_03_service_focused_portal.py`

- [ ] **Step 1: Rewrite the revision**

Replace the entire file content with:

```python
"""Add objections/archive support and remove the article CMS, inside schema ppid.

Revision ID: 20260722_03
Revises: 20260721_02
Create Date: 2026-07-22
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = "20260722_03"
down_revision: str | None = "20260721_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JENIS_KEBERATAN_SQL = (
    "jenis_keberatan IN ("
    "'Penolakan atas permintaan informasi berdasarkan alasan pengecualian', "
    "'Tidak disediakannya informasi berkala', "
    "'Tidak ditanggapinya permintaan informasi', "
    "'Permintaan informasi ditanggapi tidak sebagaimana yang diminta', "
    "'Tidak dipenuhinya permintaan informasi', "
    "'Pengenaan biaya yang tidak wajar', "
    "'Penyampaian informasi yang melebihi waktu yang diatur'"
    ")"
)


def _revoke_supabase_roles(tables: str, sequences: str) -> None:
    op.execute(
        f"""
        DO $ppid$
        DECLARE
            role_name text;
        BEGIN
            FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON TABLE {tables} FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON SEQUENCE {sequences} FROM %I',
                        role_name
                    );
                END IF;
            END LOOP;
        END
        $ppid$;
        """
    )


def upgrade() -> None:
    # The public archive sorts only completed requests. A partial index keeps
    # pending/private rows out of the index and supports stable pagination.
    op.create_index(
        "ix_permohonan_archive_processed_id",
        "permohonan_informasi",
        [sa.text("processed_at DESC"), sa.text("id DESC")],
        unique=False,
        schema="ppid",
        postgresql_where=sa.text("status IN ('approved', 'rejected')"),
    )

    op.create_table(
        "keberatan_informasi",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("ticket_number", sa.String(length=50), nullable=False),
        sa.Column("permohonan_id", sa.Integer(), nullable=False),
        sa.Column("nomor_permohonan", sa.String(length=50), nullable=False),
        sa.Column("nama_lengkap", sa.String(length=255), nullable=False),
        sa.Column("alamat", sa.Text(), nullable=False),
        sa.Column("no_telpon", sa.String(length=30), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("jenis_keberatan", sa.String(length=100), nullable=False),
        sa.Column("alasan_keberatan", sa.Text(), nullable=False),
        sa.Column("kasus_posisi", sa.Text(), nullable=False),
        sa.Column("pernyataan_disetujui", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="pending"),
        sa.Column("admin_response", sa.Text(), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("processed_by_user_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("status IN ('pending', 'responded')", name="ck_keberatan_status"),
        sa.CheckConstraint("pernyataan_disetujui IS TRUE", name="ck_keberatan_pernyataan"),
        sa.CheckConstraint(JENIS_KEBERATAN_SQL, name="ck_keberatan_jenis"),
        sa.ForeignKeyConstraint(
            ["permohonan_id"],
            ["ppid.permohonan_informasi.id"],
            name="fk_keberatan_permohonan",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["processed_by_user_id"],
            ["ppid.users.id"],
            name="fk_keberatan_processed_by_user",
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint("permohonan_id", name="uq_keberatan_permohonan_id"),
        schema="ppid",
    )
    op.create_index(
        "ix_keberatan_informasi_ticket_number",
        "keberatan_informasi",
        ["ticket_number"],
        unique=True,
        schema="ppid",
    )
    op.create_index(
        "ix_keberatan_informasi_created_id",
        "keberatan_informasi",
        ["created_at", "id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_keberatan_informasi_status_created_id",
        "keberatan_informasi",
        ["status", "created_at", "id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_keberatan_informasi_processed_by_user_id",
        "keberatan_informasi",
        ["processed_by_user_id"],
        unique=False,
        schema="ppid",
    )

    op.create_table(
        "berkas_keberatan",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("keberatan_id", sa.Integer(), nullable=False),
        sa.Column("nama_file_asli", sa.String(length=255), nullable=False),
        sa.Column("storage_path", sa.String(length=1024), nullable=False),
        sa.Column("tipe_mime", sa.String(length=255), nullable=False),
        sa.Column("ukuran_file", sa.BigInteger(), nullable=False),
        sa.Column(
            "uploaded_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.ForeignKeyConstraint(
            ["keberatan_id"],
            ["ppid.keberatan_informasi.id"],
            name="fk_berkas_keberatan",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("keberatan_id", name="uq_berkas_keberatan_id"),
        schema="ppid",
    )

    for table_name in ("keberatan_informasi", "berkas_keberatan"):
        op.execute(f"ALTER TABLE ppid.{table_name} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY {table_name}_ppid_app_all ON ppid.{table_name} "
            "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
        )

    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE ppid.keberatan_informasi TO ppid_app"
    )
    op.execute("GRANT SELECT, INSERT ON TABLE ppid.berkas_keberatan TO ppid_app")
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE "
        "ppid.keberatan_informasi_id_seq, ppid.berkas_keberatan_id_seq TO ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "ppid.keberatan_informasi, ppid.berkas_keberatan FROM PUBLIC"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "ppid.keberatan_informasi_id_seq, ppid.berkas_keberatan_id_seq FROM PUBLIC"
    )
    _revoke_supabase_roles(
        "ppid.keberatan_informasi, ppid.berkas_keberatan",
        "ppid.keberatan_informasi_id_seq, ppid.berkas_keberatan_id_seq",
    )

    # Articles/CMS are outside the service-focused portal. Revoke explicitly
    # before dropping so no stale Data API privilege survives a failed step.
    op.execute(
        "DROP POLICY IF EXISTS public_information_ppid_app_all ON ppid.public_information"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE ppid.public_information FROM ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE ppid.public_information_id_seq FROM ppid_app")
    op.drop_table("public_information", schema="ppid")


def downgrade() -> None:
    # Recreate the former article table empty. Dropped article rows cannot be
    # reconstructed by a downgrade.
    op.create_table(
        "public_information",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("slug", sa.String(length=255), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("category", sa.String(length=100), nullable=False),
        sa.Column("source_url", sa.String(length=2048), nullable=True),
        sa.Column("author", sa.String(length=255), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema="ppid",
    )
    op.create_index("ix_public_information_slug", "public_information", ["slug"], unique=True, schema="ppid")
    op.create_index("ix_public_information_published_id", "public_information", ["published_at", "id"], schema="ppid")
    op.create_index(
        "ix_public_information_category_published_id",
        "public_information",
        ["category", "published_at", "id"],
        schema="ppid",
    )
    op.execute("ALTER TABLE ppid.public_information ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY public_information_ppid_app_all ON ppid.public_information "
        "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ppid.public_information TO ppid_app"
    )
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE ppid.public_information_id_seq TO ppid_app"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE ppid.public_information FROM PUBLIC")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE ppid.public_information_id_seq FROM PUBLIC")
    _revoke_supabase_roles(
        "ppid.public_information",
        "ppid.public_information_id_seq",
    )

    for table_name in ("berkas_keberatan", "keberatan_informasi"):
        op.execute(
            f"DROP POLICY IF EXISTS {table_name}_ppid_app_all ON ppid.{table_name}"
        )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "ppid.keberatan_informasi, ppid.berkas_keberatan FROM ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "ppid.keberatan_informasi_id_seq, ppid.berkas_keberatan_id_seq FROM ppid_app"
    )
    op.drop_table("berkas_keberatan", schema="ppid")
    op.drop_index(
        "ix_keberatan_informasi_processed_by_user_id",
        table_name="keberatan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_keberatan_informasi_status_created_id",
        table_name="keberatan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_keberatan_informasi_created_id",
        table_name="keberatan_informasi",
        schema="ppid",
    )
    op.drop_index(
        "ix_keberatan_informasi_ticket_number",
        table_name="keberatan_informasi",
        schema="ppid",
    )
    op.drop_table("keberatan_informasi", schema="ppid")
    op.drop_index(
        "ix_permohonan_archive_processed_id",
        table_name="permohonan_informasi",
        schema="ppid",
    )
```

- [ ] **Step 2: Syntax-check the file**

```bash
cd systems/ppid/api
.venv/bin/python -m py_compile alembic/versions/20260722_03_service_focused_portal.py
```

Expected: no output, exit code 0

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/alembic/versions/20260722_03_service_focused_portal.py
git commit -m "refactor: create keberatan tables in ppid schema, drop ppid.public_information"
```

---

### Task 6: Rewrite revision `20260723_04` (integration idempotency → `ppid`)

**Files:**
- Modify: `systems/ppid/api/alembic/versions/20260723_04_ppid_integration_idempotency.py`

- [ ] **Step 1: Rewrite the revision**

Replace the entire file content with:

```python
"""Add integration idempotency ledger table in the ppid schema.

Revision ID: 20260723_04
Revises: 20260722_03
Create Date: 2026-07-23
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa


revision: str = "20260723_04"
down_revision: str | None = "20260722_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "integration_idempotency",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("operation", sa.String(length=50), nullable=False),
        sa.Column("idempotency_key", sa.String(length=36), nullable=False),
        sa.Column("request_sha256", sa.String(length=64), nullable=False),
        sa.Column("permohonan_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("operation", "idempotency_key", name="uq_integration_idempotency_key"),
        sa.ForeignKeyConstraint(
            ["permohonan_id"],
            ["ppid.permohonan_informasi.id"],
            name="fk_integration_idempotency_permohonan",
            ondelete="SET NULL",
        ),
        schema="ppid",
    )
    op.create_index(
        "ix_integration_idempotency_operation",
        "integration_idempotency",
        ["operation"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_integration_idempotency_permohonan_id",
        "integration_idempotency",
        ["permohonan_id"],
        unique=False,
        schema="ppid",
    )
    op.create_index(
        "ix_integration_idempotency_created_at",
        "integration_idempotency",
        ["created_at"],
        unique=False,
        schema="ppid",
    )


def downgrade() -> None:
    op.drop_index("ix_integration_idempotency_created_at", table_name="integration_idempotency", schema="ppid")
    op.drop_index("ix_integration_idempotency_permohonan_id", table_name="integration_idempotency", schema="ppid")
    op.drop_index("ix_integration_idempotency_operation", table_name="integration_idempotency", schema="ppid")
    op.drop_table("integration_idempotency", schema="ppid")
```

- [ ] **Step 2: Syntax-check the file**

```bash
cd systems/ppid/api
.venv/bin/python -m py_compile alembic/versions/20260723_04_ppid_integration_idempotency.py
```

Expected: no output, exit code 0

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/alembic/versions/20260723_04_ppid_integration_idempotency.py
git commit -m "refactor: create integration idempotency ledger in ppid schema"
```

---

### Task 7: Rewrite revision `20260727_05` (idempotency hardening → `ppid`)

**Files:**
- Modify: `systems/ppid/api/alembic/versions/20260727_05_integration_idempotency_hardening.py`

- [ ] **Step 1: Rewrite the revision**

Replace the entire file content with:

```python
"""Grant the PPID runtime role access to the integration idempotency ledger.

Revision ID: 20260727_05
Revises: 20260723_04
Create Date: 2026-07-27
"""

from collections.abc import Sequence

from alembic import op


revision: str = "20260727_05"
down_revision: str | None = "20260723_04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _revoke_supabase_roles() -> None:
    op.execute(
        """
        DO $ppid$
        DECLARE
            role_name text;
        BEGIN
            FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON TABLE ppid.integration_idempotency FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON SEQUENCE ppid.integration_idempotency_id_seq FROM %I',
                        role_name
                    );
                END IF;
            END LOOP;
        END
        $ppid$;
        """
    )


def upgrade() -> None:
    op.execute("ALTER TABLE ppid.integration_idempotency ENABLE ROW LEVEL SECURITY")
    op.execute(
        "DROP POLICY IF EXISTS integration_idempotency_ppid_app_all "
        "ON ppid.integration_idempotency"
    )
    op.execute(
        "CREATE POLICY integration_idempotency_ppid_app_all "
        "ON ppid.integration_idempotency FOR ALL TO ppid_app "
        "USING (true) WITH CHECK (true)"
    )
    op.execute("GRANT SELECT, INSERT ON TABLE ppid.integration_idempotency TO ppid_app")
    op.execute("GRANT USAGE, SELECT ON SEQUENCE ppid.integration_idempotency_id_seq TO ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON TABLE ppid.integration_idempotency FROM PUBLIC")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE ppid.integration_idempotency_id_seq FROM PUBLIC")
    _revoke_supabase_roles()


def downgrade() -> None:
    op.execute(
        "DROP POLICY IF EXISTS integration_idempotency_ppid_app_all "
        "ON ppid.integration_idempotency"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE ppid.integration_idempotency FROM ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE ppid.integration_idempotency_id_seq FROM ppid_app")
    op.execute("ALTER TABLE ppid.integration_idempotency DISABLE ROW LEVEL SECURITY")
```

- [ ] **Step 2: Syntax-check the file**

```bash
cd systems/ppid/api
.venv/bin/python -m py_compile alembic/versions/20260727_05_integration_idempotency_hardening.py
```

Expected: no output, exit code 0

- [ ] **Step 3: Commit**

```bash
git add systems/ppid/api/alembic/versions/20260727_05_integration_idempotency_hardening.py
git commit -m "refactor: retarget idempotency hardening to ppid schema"
```

---

### Task 8: Point Alembic's version table at `ppid` (`env.py`)

**Files:**
- Modify: `systems/ppid/api/alembic/env.py`

Alembic creates `ppid.alembic_version` before any revision runs (it ensures the version table at the start of `run_migrations`), so the online path must create the `ppid` schema up front. Revision `20260720_01` repeats `CREATE SCHEMA IF NOT EXISTS ppid` so offline SQL stays complete.

- [ ] **Step 1: Rewrite env.py**

Replace the entire file content with:

```python
"""Alembic environment for the conventional PPID schema."""

from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from dotenv import load_dotenv
import sqlalchemy as sa
from sqlalchemy import engine_from_config, pool

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

load_dotenv(PROJECT_ROOT / ".env.local", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)

config = context.config
if config.config_file_name:
    fileConfig(config.config_file_name)

from app.core.config import settings  # noqa: E402

database_url = settings.database_connection_url(migration=True)
# ConfigParser treats '%' specially, while it is valid in URL-encoded passwords.
config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))

from sqlmodel import SQLModel  # noqa: E402
from app.models import (  # noqa: E402,F401
    BerkasKeberatan,
    BerkasDokumen,
    KeberatanInformasi,
    PermohonanInformasi,
    User,
)

target_metadata = SQLModel.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
        version_table_schema="ppid",
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = database_url

    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        # Alembic materializes ppid.alembic_version before any revision runs,
        # so the schema must already exist. Revision 20260720_01 repeats the
        # CREATE for offline SQL completeness.
        connection.execute(sa.text("CREATE SCHEMA IF NOT EXISTS ppid"))
        connection.commit()
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
            version_table_schema="ppid",
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
```

- [ ] **Step 2: Generate offline SQL for the whole chain and inspect it**

```bash
cd systems/ppid/api
DATABASE_URL='postgresql+psycopg://u:p@db.example.com/postgres?sslmode=require' \
  .venv/bin/alembic upgrade head --sql > /tmp/ppid_schema.sql
```

Expected: exits 0, writes the full upgrade SQL to `/tmp/ppid_schema.sql`.

- [ ] **Step 3: Verify the generated SQL targets only `ppid`**

```bash
grep -c 'CREATE SCHEMA IF NOT EXISTS ppid' /tmp/ppid_schema.sql
grep -c 'CREATE TABLE ppid\.' /tmp/ppid_schema.sql
grep -Ec '(^|[^A-Za-z_])public\.' /tmp/ppid_schema.sql
grep -c 'ALTER ROLE ppid_app SET search_path = ppid' /tmp/ppid_schema.sql
grep -c 'INSERT INTO ppid.alembic_version' /tmp/ppid_schema.sql
```

Expected, in order:
- `1` (schema creation in revision 01)
- `7` (users, public_information, permohonan_informasi, berkas_dokumen, keberatan_informasi, berkas_keberatan, integration_idempotency)
- `0` (no reference to the `public` schema survives; `ppid.public_information` does not match the pattern because the preceding character is a letter)
- `1` (search_path hardening)
- `5` (one version-row insert per revision)

- [ ] **Step 4: Run the full API suite as a regression check**

```bash
cd systems/ppid/api
.venv/bin/python -m pytest -q
```

Expected: all tests pass, `test_schema_isolation.py` tests skip.

- [ ] **Step 5: Commit**

```bash
git add systems/ppid/api/alembic/env.py
git commit -m "refactor: move alembic_version into ppid schema"
```

---

### Task 9: Documentation updates

**Files:**
- Modify: `README.md` (Migration Ownership + Security Boundary sections)
- Modify: `systems/ppid/README.md` (Migration + Testing sections)

- [ ] **Step 1: Update root `README.md` Migration Ownership**

Replace:

```markdown
- **Platform Supabase** → `systems/platform/web/supabase/migrations/`
- **PPID Alembic** → `systems/ppid/api/alembic/versions/`
```

with:

```markdown
- **Platform Supabase** → `systems/platform/web/supabase/migrations/` (schema `public`)
- **PPID Alembic** → `systems/ppid/api/alembic/versions/` (dedicated `ppid` schema, including `alembic_version`)
```

- [ ] **Step 2: Update root `README.md` Security Boundary**

Append this paragraph at the end of the `## Security Boundary` section (after the sentence ending "…never receives database credentials."):

```markdown
PPID database objects live in the dedicated `ppid` schema of the shared
Supabase project, separate from Platform tables in `public`. The `ppid_app`
runtime role holds privileges only inside the `ppid` schema
(`search_path=ppid`, no GRANTs in `public`), so PPID tables are invisible to
the Supabase Data API and unreachable through Platform credentials.
```

- [ ] **Step 3: Update `systems/ppid/README.md` Migration section**

Replace the entire `## Migration` section (from `## Migration` up to but not including `## Integration API`) with:

````markdown
## Migration

PPID menggunakan Alembic untuk migrasi database. Semua objek PPID (termasuk
`alembic_version`) berada di schema `ppid` yang dedicated pada proyek Supabase
bersama; tabel Platform tetap di schema `public`. Role runtime `ppid_app`
memakai `search_path=ppid` dan tidak memiliki GRANT apa pun di `public`.

Jalankan migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

### Reset schema (drop & recreate)

Karena database bersama belum menyimpan data PPID penting, schema dapat
dibangun ulang dari nol. Script reset dijaga oleh `PPID_SCHEMA_RESET_CONFIRMED`
dan hanya menghapus objek legacy PPID yang disebutkan eksplisit di schema
`public` (tidak pernah `DROP SCHEMA`):

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run \
  -e PPID_SCHEMA_RESET_CONFIRMED=true \
  ppid-api python -m scripts.reset_ppid_schema

docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

Setiap migrasi tulisan tangan berikutnya WAJIB mengualifikasi objek dengan
`schema="ppid"` (atau prefix `ppid.` pada SQL mentah).
````

- [ ] **Step 4: Document the isolation test in `systems/ppid/README.md` Testing section**

Append at the end of the `## Testing` section:

````markdown
Test isolasi schema membuktikan batas keamanan `ppid` pada database live
dengan kredensial role `ppid_app` (di-skip secara default):

```bash
cd systems/ppid/api
set -a && source ../.env && set +a
PPID_SCHEMA_ISOLATION_TEST=true .venv/bin/python -m pytest \
  tests/test_schema_isolation.py -v
```
````

- [ ] **Step 5: Commit**

```bash
git add README.md systems/ppid/README.md
git commit -m "docs: document PPID dedicated schema boundary and reset procedure"
```

---

### Task 10: Execute the reset and rebuild on the hosted Supabase project

**Files:** none (operational task; mutates the shared hosted database `mugmiizchsoknjxvbjxk`)

Development and production share this one hosted project, so the reset runs exactly once (spec §5.3). The legacy `public` PPID tables hold no important data (spec §2).

- [ ] **Step 1: Record the RED baseline — isolation test fails pre-rebuild**

```bash
cd systems/ppid/api
set -a && source ../.env && set +a
PPID_SCHEMA_ISOLATION_TEST=true .venv/bin/python -m pytest tests/test_schema_isolation.py -v
```

Expected: FAIL — `SHOW search_path` is not `ppid`, `to_regclass('ppid.users')` is NULL, and legacy GRANTs exist in `public`. This confirms the tests genuinely probe the boundary. Do not proceed if the tests error for a different reason (e.g., connection failure) — fix connectivity first.

- [ ] **Step 2: Run the guarded reset (drops legacy `public` PPID tables)**

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run \
  -e PPID_SCHEMA_RESET_CONFIRMED=true \
  ppid-api python -m scripts.reset_ppid_schema
```

Expected: exit 0 with `Objek legacy public dihapus: berkas_dokumen, berkas_keberatan, keberatan_informasi, integration_idempotency, permohonan_informasi, users, alembic_version` (`public_information` is absent at the old head, so it is silently skipped by `IF EXISTS`).

- [ ] **Step 3: Rebuild the schema from zero**

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

Expected: `Running upgrade  -> 20260720_01` … `20260723_04 -> 20260727_05`, exit 0. If a revision fails, Postgres rolls that revision back; fix and re-run — Alembic resumes from `ppid.alembic_version`.

- [ ] **Step 4: Recreate the PPID stack**

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env up --build -d
```

Expected: `ppid-api`, `ppid-mcp-server`, `ppid-web` containers start. The first admin is re-seeded automatically from `FIRST_ADMIN_USERNAME`/`FIRST_ADMIN_PASSWORD` on API startup against the fresh schema.

- [ ] **Step 5: Health checks**

```bash
curl -fsS http://localhost:8000/api/health
curl -fsS http://localhost:8001/readyz
```

Expected: both exit 0 (`/api/health` returns a healthy JSON payload; `/readyz` reports ready).

- [ ] **Step 6: GREEN — isolation test passes against the rebuilt schema**

```bash
cd systems/ppid/api
set -a && source ../.env && set +a
PPID_SCHEMA_ISOLATION_TEST=true .venv/bin/python -m pytest tests/test_schema_isolation.py -v
```

Expected: 4 PASSED — search_path is `ppid`, all seven PPID objects exist only in `ppid`, zero `ppid_app` grants in `public`, and the `ppid.users` SELECT/INSERT round-trip succeeds while UPDATE is denied.

---

### Task 11: Full verification

**Files:** none

- [ ] **Step 1: PPID API suite**

```bash
npm run test:ppid-api
```

Expected: all tests pass (isolation tests skip without the guard env var).

- [ ] **Step 2: Cross-plane contract tests (`ppid-integration-v1`, `ppid-mcp-v2`)**

```bash
npm run test:ppid-cross-plane
```

Expected: pass. Wiped idempotency keys from the reset are acceptable pre-launch (spec §6).

- [ ] **Step 3: Repository-wide verification**

```bash
npm run verify
```

Expected: pass.

---

## Rollback

Full rollback = `git revert` the migration rewrite commits, then re-run Task 10 steps 2–4 (reset + upgrade). Tables land back in `public`. There is no inter-revision downgrade path after the rewrite — the accepted trade-off of the approved drop-and-recreate approach (spec §5.4).
