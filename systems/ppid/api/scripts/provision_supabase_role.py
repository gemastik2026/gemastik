"""Enable the least-privileged PPID runtime role without logging its password."""

from __future__ import annotations

import getpass
import os

import psycopg
from psycopg import sql

from app.core.config import settings
from scripts.migrate_legacy import database_dsn

ROLE_NAME = "ppid_app"


def runtime_password() -> str:
    password = (
        os.getenv("PPID_APP_DB_PASSWORD")
        or settings.POSTGRES_PASSWORD
        or getpass.getpass("Password baru untuk role database ppid_app: ")
    )
    if len(password) < 20:
        raise ValueError("Password role database minimal 20 karakter")
    return password


def provision() -> None:
    if not settings.DATABASE_MIGRATION_URL:
        raise RuntimeError(
            "DATABASE_MIGRATION_URL owner wajib diatur untuk provisioning role"
        )

    owner_dsn = database_dsn(
        settings.database_connection_url(migration=True),
        require_ssl=True,
    )
    password = runtime_password()

    with psycopg.connect(owner_dsn) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT rolcreaterole FROM pg_roles WHERE rolname = current_user"
            )
            current_role = cursor.fetchone()
            if not current_role or not current_role[0]:
                raise RuntimeError("Koneksi migrasi tidak memiliki hak CREATEROLE")

            cursor.execute(
                "SELECT 1 FROM pg_roles WHERE rolname = %s",
                (ROLE_NAME,),
            )
            if cursor.fetchone() is None:
                raise RuntimeError(
                    "Role ppid_app belum dibuat; jalankan alembic upgrade head dahulu"
                )

            # sql.Literal quotes the secret safely. Never print the rendered SQL
            # or the exception text because both may contain the password.
            cursor.execute(
                sql.SQL("ALTER ROLE {} WITH LOGIN PASSWORD {}").format(
                    sql.Identifier(ROLE_NAME),
                    sql.Literal(password),
                )
            )
        connection.commit()


def main() -> int:
    try:
        provision()
    except Exception:
        print(
            "Provisioning role database gagal. Periksa owner URL, revision "
            "Alembic, dan panjang password; detail sensitif tidak ditampilkan."
        )
        return 1
    print("Role database ppid_app siap digunakan oleh FastAPI.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
