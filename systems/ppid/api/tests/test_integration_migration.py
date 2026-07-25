from __future__ import annotations

from pathlib import Path

from sqlmodel import SQLModel


def test_integration_idempotency_table_exists() -> None:
    assert "integration_idempotency" in SQLModel.metadata.tables


def test_integration_idempotency_columns() -> None:
    table = SQLModel.metadata.tables["integration_idempotency"]
    columns = {column.name for column in table.columns}
    expected = {"id", "operation", "idempotency_key", "request_sha256", "permohonan_id", "created_at"}
    assert expected <= columns
    assert "id" in columns
    assert "operation" in columns
    assert "idempotency_key" in columns
    assert "request_sha256" in columns
    assert "permohonan_id" in columns
    assert "created_at" in columns


def test_idempotency_ledger_is_hardened_for_the_runtime_role() -> None:
    migration = (
        Path(__file__).parents[1]
        / "alembic/versions/20260727_05_integration_idempotency_hardening.py"
    )
    source = migration.read_text()

    assert "ENABLE ROW LEVEL SECURITY" in source
    assert "integration_idempotency_ppid_app_all" in source
    assert source.index("DROP POLICY IF EXISTS integration_idempotency_ppid_app_all") < source.index(
        "CREATE POLICY integration_idempotency_ppid_app_all"
    )
    assert "GRANT SELECT, INSERT ON TABLE public.integration_idempotency TO ppid_app" in source
    assert "integration_idempotency_id_seq TO ppid_app" in source
    assert "REVOKE ALL PRIVILEGES ON TABLE public.integration_idempotency FROM PUBLIC" in source
