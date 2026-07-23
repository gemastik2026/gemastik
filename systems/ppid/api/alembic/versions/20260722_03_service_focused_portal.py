"""Add objections/archive support and remove the article CMS.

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
            ["permohonan_informasi.id"],
            name="fk_keberatan_permohonan",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["processed_by_user_id"],
            ["users.id"],
            name="fk_keberatan_processed_by_user",
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint("permohonan_id", name="uq_keberatan_permohonan_id"),
    )
    op.create_index(
        "ix_keberatan_informasi_ticket_number",
        "keberatan_informasi",
        ["ticket_number"],
        unique=True,
    )
    op.create_index(
        "ix_keberatan_informasi_created_id",
        "keberatan_informasi",
        ["created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_keberatan_informasi_status_created_id",
        "keberatan_informasi",
        ["status", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_keberatan_informasi_processed_by_user_id",
        "keberatan_informasi",
        ["processed_by_user_id"],
        unique=False,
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
            ["keberatan_informasi.id"],
            name="fk_berkas_keberatan",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("keberatan_id", name="uq_berkas_keberatan_id"),
    )

    for table_name in ("keberatan_informasi", "berkas_keberatan"):
        op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY {table_name}_ppid_app_all ON public.{table_name} "
            "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
        )

    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE public.keberatan_informasi TO ppid_app"
    )
    op.execute("GRANT SELECT, INSERT ON TABLE public.berkas_keberatan TO ppid_app")
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE "
        "public.keberatan_informasi_id_seq, public.berkas_keberatan_id_seq TO ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "public.keberatan_informasi, public.berkas_keberatan FROM PUBLIC"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "public.keberatan_informasi_id_seq, public.berkas_keberatan_id_seq FROM PUBLIC"
    )
    _revoke_supabase_roles(
        "public.keberatan_informasi, public.berkas_keberatan",
        "public.keberatan_informasi_id_seq, public.berkas_keberatan_id_seq",
    )

    # Articles/CMS are outside the service-focused portal. Revoke explicitly
    # before dropping so no stale Data API privilege survives a failed step.
    op.execute(
        "DROP POLICY IF EXISTS public_information_ppid_app_all ON public.public_information"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE public.public_information FROM ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE public.public_information_id_seq FROM ppid_app")
    op.drop_table("public_information")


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
    )
    op.create_index("ix_public_information_slug", "public_information", ["slug"], unique=True)
    op.create_index("ix_public_information_published_id", "public_information", ["published_at", "id"])
    op.create_index(
        "ix_public_information_category_published_id",
        "public_information",
        ["category", "published_at", "id"],
    )
    op.execute("ALTER TABLE public.public_information ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY public_information_ppid_app_all ON public.public_information "
        "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.public_information TO ppid_app"
    )
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE public.public_information_id_seq TO ppid_app"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE public.public_information FROM PUBLIC")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE public.public_information_id_seq FROM PUBLIC")
    _revoke_supabase_roles(
        "public.public_information",
        "public.public_information_id_seq",
    )

    for table_name in ("berkas_keberatan", "keberatan_informasi"):
        op.execute(
            f"DROP POLICY IF EXISTS {table_name}_ppid_app_all ON public.{table_name}"
        )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "public.keberatan_informasi, public.berkas_keberatan FROM ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "public.keberatan_informasi_id_seq, public.berkas_keberatan_id_seq FROM ppid_app"
    )
    op.drop_table("berkas_keberatan")
    op.drop_index(
        "ix_keberatan_informasi_processed_by_user_id",
        table_name="keberatan_informasi",
    )
    op.drop_index(
        "ix_keberatan_informasi_status_created_id",
        table_name="keberatan_informasi",
    )
    op.drop_index(
        "ix_keberatan_informasi_created_id",
        table_name="keberatan_informasi",
    )
    op.drop_index(
        "ix_keberatan_informasi_ticket_number",
        table_name="keberatan_informasi",
    )
    op.drop_table("keberatan_informasi")
    op.drop_index("ix_permohonan_archive_processed_id", table_name="permohonan_informasi")
