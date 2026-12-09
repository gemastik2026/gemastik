"""
File: backend/app/db/database.py
Deskripsi: Konfigurasi koneksi database dan session generator.
"""

from sqlalchemy.pool import StaticPool
from sqlalchemy.engine import make_url
from sqlmodel import Session, create_engine

from app.core.config import Settings
from app.core.config import settings


def postgres_connect_args(database_settings: Settings) -> dict[str, object]:
    args: dict[str, object] = {
        "connect_timeout": database_settings.DATABASE_CONNECT_TIMEOUT_SECONDS,
        "application_name": "ppid-portal-api",
    }
    if make_url(database_settings.database_connection_url()).port == 6543:
        args["prepare_threshold"] = None
    return args


database_url = settings.database_connection_url()
engine_options: dict[str, object] = {
    "echo": False,
    "pool_pre_ping": True,
    "hide_parameters": True,
}
if database_url.startswith("sqlite"):
    engine_options["connect_args"] = {"check_same_thread": False}
    if database_url.rstrip("/") in {"sqlite:", "sqlite://"} or database_url.endswith(":memory:"):
        engine_options["poolclass"] = StaticPool
else:
    # Keep each long-lived API process within a small, explicit connection
    # budget. This works with a direct Supabase connection and Supavisor's
    # session pooler without multiplying the project's connection usage.
    engine_options.update(
        pool_size=settings.DATABASE_POOL_SIZE,
        max_overflow=settings.DATABASE_MAX_OVERFLOW,
        pool_timeout=settings.DATABASE_POOL_TIMEOUT_SECONDS,
        pool_recycle=settings.DATABASE_POOL_RECYCLE_SECONDS,
        pool_use_lifo=True,
        connect_args=postgres_connect_args(settings),
    )
engine = create_engine(database_url, **engine_options)


def get_db():
    """Generator dependensi database session."""
    with Session(engine) as session:
        yield session
