"""Unit tests for the guarded legacy-public-schema reset script."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from scripts import reset_ppid_schema
from scripts.reset_ppid_schema import CONFIRM_FLAG, LEGACY_TABLES, ResetError


class _FakeCursor:
    def __init__(self, connection: "_FakeConnection") -> None:
        self._connection = connection
        self._result: list = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def execute(self, query: str, params: tuple | None = None) -> None:
        self._connection.executed.append((query, params))
        self._result = self._connection.responder(query, params)

    def fetchone(self):
        return self._result[0] if self._result else None


class _FakeConnection:
    def __init__(self, responder) -> None:
        self.responder = responder
        self.executed: list[tuple[str, tuple | None]] = []
        self.committed = False

    def __enter__(self) -> "_FakeConnection":
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def commit(self) -> None:
        self.committed = True


OWNER_SETTINGS = SimpleNamespace(
    DATABASE_MIGRATION_URL="postgresql://owner:secret@db.example.com/postgres?sslmode=require",
    database_connection_url=lambda *, migration=False: (
        "postgresql+psycopg://owner:secret@db.example.com/postgres?sslmode=require"
    ),
)


def _responder(current_user: str = "postgres", existing: set[str] | None = None,
               relkinds: dict[str, str] | None = None):
    existing = existing if existing is not None else set(LEGACY_TABLES)
    relkinds = relkinds or {}

    def respond(query: str, params: tuple | None) -> list:
        if "current_user" in query:
            return [(current_user,)]
        if "pg_class" in query:
            name = params[0]
            if name not in existing:
                return []
            return [(relkinds.get(name, "r"),)]
        return []

    return respond


def _patch(monkeypatch: pytest.MonkeyPatch, connection: _FakeConnection,
           settings: SimpleNamespace = OWNER_SETTINGS) -> None:
    monkeypatch.setenv(CONFIRM_FLAG, "true")
    monkeypatch.setattr(reset_ppid_schema, "settings", settings)
    monkeypatch.setattr(
        reset_ppid_schema.psycopg, "connect", lambda dsn: connection
    )


def test_requires_confirmation_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CONFIRM_FLAG, raising=False)
    with pytest.raises(ResetError, match=CONFIRM_FLAG):
        reset_ppid_schema.reset()


def test_main_aborts_without_confirmation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CONFIRM_FLAG, raising=False)
    assert reset_ppid_schema.main() == 1


def test_requires_owner_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(CONFIRM_FLAG, "true")
    monkeypatch.setattr(
        reset_ppid_schema,
        "settings",
        SimpleNamespace(DATABASE_MIGRATION_URL=None),
    )
    with pytest.raises(ResetError, match="DATABASE_MIGRATION_URL"):
        reset_ppid_schema.reset()


def test_refuses_ppid_app_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    connection = _FakeConnection(_responder(current_user="ppid_app"))
    _patch(monkeypatch, connection)
    with pytest.raises(ResetError, match="owner"):
        reset_ppid_schema.reset()
    assert not any("DROP TABLE" in query for query, _ in connection.executed)


def test_aborts_on_non_table_object(monkeypatch: pytest.MonkeyPatch) -> None:
    connection = _FakeConnection(_responder(relkinds={"users": "v"}))
    _patch(monkeypatch, connection)
    with pytest.raises(ResetError, match="bukan tabel biasa"):
        reset_ppid_schema.reset()
    assert not any("DROP TABLE" in query for query, _ in connection.executed)


def test_drops_only_existing_named_tables_in_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    existing = {"users", "permohonan_informasi", "alembic_version"}
    connection = _FakeConnection(_responder(existing=existing))
    _patch(monkeypatch, connection)

    dropped = reset_ppid_schema.reset()

    assert dropped == ["permohonan_informasi", "users", "alembic_version"]
    drops = [query for query, _ in connection.executed if "DROP TABLE" in query]
    assert drops == [
        'DROP TABLE IF EXISTS public."permohonan_informasi"',
        'DROP TABLE IF EXISTS public."users"',
        'DROP TABLE IF EXISTS public."alembic_version"',
    ]
    assert connection.committed


def test_main_success(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    connection = _FakeConnection(_responder())
    _patch(monkeypatch, connection)
    assert reset_ppid_schema.main() == 0
    assert "users" in capsys.readouterr().out
