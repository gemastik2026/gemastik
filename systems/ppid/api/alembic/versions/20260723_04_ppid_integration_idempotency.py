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
    op.drop_index(
        "ix_integration_idempotency_created_at", table_name="integration_idempotency", schema="ppid"
    )
    op.drop_index(
        "ix_integration_idempotency_permohonan_id",
        table_name="integration_idempotency",
        schema="ppid",
    )
    op.drop_index(
        "ix_integration_idempotency_operation", table_name="integration_idempotency", schema="ppid"
    )
    op.drop_table("integration_idempotency", schema="ppid")
