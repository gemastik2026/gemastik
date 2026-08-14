from __future__ import annotations

from sqlmodel import SQLModel, Session, create_engine


def build_engine(database_url: str):
    connect_args = {"check_same_thread": False} if database_url.startswith("sqlite") else {}
    return create_engine(database_url, connect_args=connect_args, pool_pre_ping=True)


def init_db(engine) -> None:
    SQLModel.metadata.create_all(engine)


def session_for(engine):
    return Session(engine)
