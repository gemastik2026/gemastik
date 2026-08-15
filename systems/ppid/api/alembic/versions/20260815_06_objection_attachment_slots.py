"""Allow two named optional attachment slots for information objections.

Revision ID: 20260815_06
Revises: 20260727_05
Create Date: 2026-08-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20260815_06"
down_revision: str | None = "20260727_05"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "berkas_keberatan",
        sa.Column("jenis_berkas", sa.String(length=30), nullable=True),
        schema="ppid",
    )
    # Existing public submissions used the single supporting-file slot.
    op.execute(
        "UPDATE ppid.berkas_keberatan "
        "SET jenis_berkas = 'dokumen_pendukung' "
        "WHERE jenis_berkas IS NULL"
    )
    op.alter_column(
        "berkas_keberatan",
        "jenis_berkas",
        existing_type=sa.String(length=30),
        nullable=False,
        schema="ppid",
    )
    op.drop_constraint(
        "uq_berkas_keberatan_id",
        "berkas_keberatan",
        type_="unique",
        schema="ppid",
    )
    op.create_check_constraint(
        "ck_berkas_keberatan_jenis",
        "berkas_keberatan",
        "jenis_berkas IN ('ktp', 'dokumen_pendukung')",
        schema="ppid",
    )
    op.create_unique_constraint(
        "uq_berkas_keberatan_jenis",
        "berkas_keberatan",
        ["keberatan_id", "jenis_berkas"],
        schema="ppid",
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_berkas_keberatan_jenis",
        "berkas_keberatan",
        type_="unique",
        schema="ppid",
    )
    op.drop_constraint(
        "ck_berkas_keberatan_jenis",
        "berkas_keberatan",
        type_="check",
        schema="ppid",
    )
    op.create_unique_constraint(
        "uq_berkas_keberatan_id",
        "berkas_keberatan",
        ["keberatan_id"],
        schema="ppid",
    )
    op.drop_column("berkas_keberatan", "jenis_berkas", schema="ppid")
