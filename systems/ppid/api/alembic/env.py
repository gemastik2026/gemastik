"""Alembic environment for the conventional PPID schema."""

from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from dotenv import load_dotenv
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
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
