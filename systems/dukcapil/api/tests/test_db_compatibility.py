from __future__ import annotations

from sqlalchemy import inspect
from sqlmodel import create_engine

from systems.dukcapil.api.app.db import init_db


def test_init_db_upgrades_existing_event_table_with_admin_actor_column():
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE dukcapil_application_events (id VARCHAR(36) PRIMARY KEY, application_id VARCHAR(36), status VARCHAR(32), reason VARCHAR(1000), created_at DATETIME)"
        )

    init_db(engine)

    columns = {
        column["name"] for column in inspect(engine).get_columns("dukcapil_application_events")
    }
    assert "actor_admin_id" in columns
