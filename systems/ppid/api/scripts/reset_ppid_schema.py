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
