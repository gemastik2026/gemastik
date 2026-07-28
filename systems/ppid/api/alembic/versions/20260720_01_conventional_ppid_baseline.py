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
