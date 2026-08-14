from __future__ import annotations

from sqlalchemy import inspect as sqlalchemy_inspect
from sqlmodel import SQLModel, Session, create_engine


def build_engine(database_url: str):
    connect_args = {"check_same_thread": False} if database_url.startswith("sqlite") else {}
    return create_engine(database_url, connect_args=connect_args, pool_pre_ping=True)


def init_db(engine) -> None:
    SQLModel.metadata.create_all(engine)
    _ensure_admin_actor_column(engine)


def _ensure_admin_actor_column(engine) -> None:
    """Apply the additive admin audit change to an existing MVP database.

    The MVP originally used ``create_all`` rather than executing Alembic at
    startup.  ``create_all`` does not alter an already-created event table, so
    a database created before admin auth would otherwise fail on detail reads.
    """
    event_tables = {"dukcapil_application_events", "dpmptsp_application_events"}
    inspector = sqlalchemy_inspect(engine)
    table_names = set(inspector.get_table_names())
    for table_name in event_tables.intersection(table_names):
        columns = {column["name"] for column in inspector.get_columns(table_name)}
        index_name = f"ix_{table_name}_actor_admin_id"
        with engine.begin() as connection:
            if "actor_admin_id" not in columns:
                connection.exec_driver_sql(
                    f'ALTER TABLE "{table_name}" ADD COLUMN actor_admin_id VARCHAR(36)'
                )
            connection.exec_driver_sql(
                f'CREATE INDEX IF NOT EXISTS "{index_name}" ON "{table_name}" (actor_admin_id)'
            )


def session_for(engine):
    return Session(engine)
