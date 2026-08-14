from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import create_engine

sys.path.insert(0, str(Path(__file__).parents[4]))

from systems.dukcapil.api.app.main import create_app  # noqa: E402


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    app = create_app(
        engine=engine,
        integration_token="integration-secret",
        officer_token="officer-secret",
        admin_username="admin-test",
        admin_password="password-test-123",
        session_secret="test-session-secret-that-is-long-enough-32",
        admin_origins=["http://testserver"],
        cookie_secure=False,
        cookie_samesite="strict",
    )
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def integration_headers():
    return {"X-Integration-Token": "integration-secret"}


@pytest.fixture()
def officer_headers():
    return {"X-Officer-Token": "officer-secret"}
