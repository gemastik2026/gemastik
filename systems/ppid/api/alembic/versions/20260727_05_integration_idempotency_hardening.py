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
                        'REVOKE ALL PRIVILEGES ON TABLE public.integration_idempotency FROM %I',
                        role_name
                    );
                    EXECUTE format(
                        'REVOKE ALL PRIVILEGES ON SEQUENCE public.integration_idempotency_id_seq FROM %I',
                        role_name
                    );
                END IF;
            END LOOP;
        END
        $ppid$;
        """
    )


def upgrade() -> None:
    op.execute("ALTER TABLE public.integration_idempotency ENABLE ROW LEVEL SECURITY")
    op.execute(
        "DROP POLICY IF EXISTS integration_idempotency_ppid_app_all "
        "ON public.integration_idempotency"
    )
    op.execute(
        "CREATE POLICY integration_idempotency_ppid_app_all "
        "ON public.integration_idempotency FOR ALL TO ppid_app "
        "USING (true) WITH CHECK (true)"
    )
    op.execute("GRANT SELECT, INSERT ON TABLE public.integration_idempotency TO ppid_app")
    op.execute("GRANT USAGE, SELECT ON SEQUENCE public.integration_idempotency_id_seq TO ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON TABLE public.integration_idempotency FROM PUBLIC")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE public.integration_idempotency_id_seq FROM PUBLIC")
    _revoke_supabase_roles()


def downgrade() -> None:
    op.execute(
        "DROP POLICY IF EXISTS integration_idempotency_ppid_app_all "
        "ON public.integration_idempotency"
    )
    op.execute("REVOKE ALL PRIVILEGES ON TABLE public.integration_idempotency FROM ppid_app")
    op.execute("REVOKE ALL PRIVILEGES ON SEQUENCE public.integration_idempotency_id_seq FROM ppid_app")
    op.execute("ALTER TABLE public.integration_idempotency DISABLE ROW LEVEL SECURITY")
