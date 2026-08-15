"""Store NIK for status lookup and remove verification-code authentication."""

from __future__ import annotations

import json
import re

from alembic import op
import sqlalchemy as sa

revision = "0003_nik_status_lookup"
down_revision = "0002_admin_auth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("dukcapil_applications") as batch:
        batch.add_column(sa.Column("nik", sa.String(length=16), nullable=True))
        batch.create_index("ix_dukcapil_applications_nik", ["nik"], unique=False)

    connection = op.get_bind()
    rows = connection.execute(
        sa.text("SELECT id, payload_json FROM dukcapil_applications")
    ).mappings()
    for row in rows:
        try:
            payload = json.loads(row["payload_json"])
        except (TypeError, json.JSONDecodeError):
            continue
        candidate = payload.get("nik") if isinstance(payload, dict) else None
        if not isinstance(candidate, str):
            continue
        candidate = candidate.strip()
        if not re.fullmatch(r"\d{16}", candidate):
            continue
        connection.execute(
            sa.text("UPDATE dukcapil_applications SET nik = :nik WHERE id = :id"),
            {"nik": candidate, "id": row["id"]},
        )

    with op.batch_alter_table("dukcapil_applications") as batch:
        batch.drop_column("verification_code")


def downgrade() -> None:
    with op.batch_alter_table("dukcapil_applications") as batch:
        batch.add_column(sa.Column("verification_code", sa.String(length=80), nullable=True))
        batch.drop_index("ix_dukcapil_applications_nik")
        batch.drop_column("nik")
