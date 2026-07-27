"""Alembic environment for the conventional PPID schema."""

from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from dotenv import load_dotenv
import sqlalchemy as sa
from sqlalchemy import engine_from_config, pool

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

load_dotenv(PROJECT_ROOT / ".env.local", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)

config = context.config
if config.config_file_name:
    fileConfig(config.config_file_name)

from app.core.config import settings  # noqa: E402

database_url = settings.database_connection_url(migration=True)
# ConfigParser treats '%' specially, while it is valid in URL-encoded passwords.
config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))

from sqlmodel import SQLModel  # noqa: E402
from app.models import (  # noqa: E402,F401
    BerkasKeberatan,
    BerkasDokumen,
    KeberatanInformasi,
    PermohonanInformasi,
    User,
)

target_metadata = SQLModel.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
        version_table_schema="ppid",
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = database_url

    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        # Alembic materializes ppid.alembic_version before any revision runs,
        # so the schema must already exist. Revision 20260720_01 repeats the
        # CREATE for offline SQL completeness.
        connection.execute(sa.text("CREATE SCHEMA IF NOT EXISTS ppid"))
        connection.commit()
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
            version_table_schema="ppid",
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
