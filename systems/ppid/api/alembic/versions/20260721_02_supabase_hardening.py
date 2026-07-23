"""Harden the conventional PPID schema for Supabase-hosted PostgreSQL.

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
    )
    op.drop_index(
        "ix_permohonan_informasi_nik",
        table_name="permohonan_informasi",
    )
    op.drop_index(
        "ix_berkas_dokumen_permohonan_id",
        table_name="berkas_dokumen",
    )
    op.create_index(
        "ix_permohonan_informasi_processed_by_user_id",
        "permohonan_informasi",
        ["processed_by_user_id"],
        unique=False,
    )
    op.create_index(
        "ix_permohonan_informasi_created_id",
        "permohonan_informasi",
        ["created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_permohonan_informasi_status_created_id",
        "permohonan_informasi",
        ["status", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_public_information_published_id",
        "public_information",
        ["published_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_public_information_category_published_id",
        "public_information",
        ["category", "published_at", "id"],
        unique=False,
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

    # The browser never talks to Supabase's Data API. Only the least-privileged
    # ppid_app backend role receives policies; anon/authenticated receive none.
    for table_name in (*APP_TABLES, "alembic_version"):
        op.execute(
            f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY"
        )

    # Alembic's internal version table must never be reachable through the
    # Data API. A restrictive deny policy keeps the intent explicit and avoids
    # leaving an RLS-enabled table without any policy.
    op.execute(
        "CREATE POLICY alembic_version_no_access "
        "ON public.alembic_version AS RESTRICTIVE FOR ALL TO PUBLIC "
        "USING (false) WITH CHECK (false)"
    )

    op.execute("GRANT USAGE ON SCHEMA public TO ppid_app")
    op.execute("GRANT SELECT, INSERT ON TABLE public.users TO ppid_app")
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "
        "public.public_information TO ppid_app"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE "
        "public.permohonan_informasi TO ppid_app"
    )
    op.execute(
        "GRANT SELECT, INSERT ON TABLE public.berkas_dokumen TO ppid_app"
    )
    op.execute(
        "GRANT USAGE, SELECT ON SEQUENCE "
        "public.users_id_seq, public.public_information_id_seq, "
        "public.permohonan_informasi_id_seq, public.berkas_dokumen_id_seq "
        "TO ppid_app"
    )
    for table_name in APP_TABLES:
        op.execute(
            f"CREATE POLICY {table_name}_ppid_app_all ON public.{table_name} "
            "FOR ALL TO ppid_app USING (true) WITH CHECK (true)"
        )

    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "public.users, public.public_information, "
        "public.permohonan_informasi, public.berkas_dokumen, "
        "public.alembic_version FROM PUBLIC"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "public.users_id_seq, public.public_information_id_seq, "
        "public.permohonan_informasi_id_seq, public.berkas_dokumen_id_seq "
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
                        'public.users, public.public_information, '
                        'public.permohonan_informasi, public.berkas_dokumen, '
                        'public.alembic_version FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON SEQUENCE '
                        'public.users_id_seq, public.public_information_id_seq, '
                        'public.permohonan_informasi_id_seq, public.berkas_dokumen_id_seq '
                        'FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'ALTER DEFAULT PRIVILEGES IN SCHEMA public '
                        'REVOKE ALL PRIVILEGES ON TABLES FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'ALTER DEFAULT PRIVILEGES IN SCHEMA public '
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
        "ON public.alembic_version"
    )
    for table_name in APP_TABLES:
        op.execute(
            f"DROP POLICY IF EXISTS {table_name}_ppid_app_all "
            f"ON public.{table_name}"
        )
    op.execute(
        "REVOKE ALL PRIVILEGES ON TABLE "
        "public.users, public.public_information, "
        "public.permohonan_informasi, public.berkas_dokumen FROM ppid_app"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON SEQUENCE "
        "public.users_id_seq, public.public_information_id_seq, "
        "public.permohonan_informasi_id_seq, public.berkas_dokumen_id_seq "
        "FROM ppid_app"
    )
    op.execute("REVOKE USAGE ON SCHEMA public FROM ppid_app")

    for table_name in (*APP_TABLES, "alembic_version"):
        op.execute(
            f"ALTER TABLE public.{table_name} DISABLE ROW LEVEL SECURITY"
        )

    op.drop_index(
        "ix_public_information_category_published_id",
        table_name="public_information",
    )
    op.drop_index(
        "ix_public_information_published_id",
        table_name="public_information",
    )
    op.drop_index(
        "ix_permohonan_informasi_status_created_id",
        table_name="permohonan_informasi",
    )
    op.drop_index(
        "ix_permohonan_informasi_created_id",
        table_name="permohonan_informasi",
    )
    op.drop_index(
        "ix_permohonan_informasi_processed_by_user_id",
        table_name="permohonan_informasi",
    )
    op.create_index(
        "ix_berkas_dokumen_permohonan_id",
        "berkas_dokumen",
        ["permohonan_id"],
        unique=False,
    )
    op.create_index(
        "ix_permohonan_informasi_nik",
        "permohonan_informasi",
        ["nik"],
        unique=False,
    )
    op.create_index(
        "ix_public_information_category",
        "public_information",
        ["category"],
        unique=False,
    )
