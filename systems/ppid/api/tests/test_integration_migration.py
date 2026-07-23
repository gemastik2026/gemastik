from __future__ import annotations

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
