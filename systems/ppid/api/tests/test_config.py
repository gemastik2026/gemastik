import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.db.database import postgres_connect_args
from scripts.provision_supabase_role import runtime_password


def production_settings(**overrides) -> Settings:
    values = {
        "_env_file": None,
        "DATABASE_URL": None,
        "POSTGRES_HOST": "db",
        "POSTGRES_PORT": 5432,
        "POSTGRES_DB": "ppid",
        "POSTGRES_USER": "admin",
        "POSTGRES_PASSWORD": "p@ss:word",
        "ENVIRONMENT": "production",
        "CORS_ORIGINS": "https://ppid.example.test",
        "COOKIE_SECURE": True,
        "COOKIE_SAMESITE": "strict",
    }
    values.update(overrides)
    return Settings(**values)


def test_database_url_quotes_reserved_password_characters() -> None:
    url = production_settings().database_connection_url()
    assert "p%40ss%3Aword" in url
    assert "sslmode=require" in url


def test_supabase_dashboard_url_uses_psycopg3_and_ssl() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL=(
            "postgresql://postgres.kaeqhpuzgmbohriyoftc:password@"
            "aws-0-example.pooler.supabase.com:5432/postgres"
        ),
    )

    url = settings.database_connection_url()

    assert url.startswith("postgresql+psycopg://")
    assert "sslmode=require" in url


def test_alembic_can_use_separate_direct_migration_url() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql://runtime:password@pooler.example.test/postgres",
        DATABASE_MIGRATION_URL=(
            "postgresql://owner:password@db.kaeqhpuzgmbohriyoftc.supabase.co/postgres"
        ),
    )

    assert "pooler.example.test" in settings.database_connection_url()
    assert "db.kaeqhpuzgmbohriyoftc.supabase.co" in settings.database_connection_url(
        migration=True
    )


def test_transaction_pooler_disables_prepared_statements() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL=(
            "postgresql://ppid_app:password@"
            "aws-0-example.pooler.supabase.com:6543/postgres"
        ),
        ENVIRONMENT="development",
    )

    assert postgres_connect_args(settings)["prepare_threshold"] is None


def test_runtime_database_role_requires_strong_password(monkeypatch) -> None:
    monkeypatch.setenv("PPID_APP_DB_PASSWORD", "terlalu-pendek")
    with pytest.raises(ValueError, match="minimal 20"):
        runtime_password()


@pytest.mark.parametrize(
    "override",
    [
        {"CORS_ORIGINS": "*"},
        {"CORS_ORIGINS": "https://*.example.test"},
        {"CORS_ORIGINS": "http://ppid.example.test"},
        {"CORS_ORIGINS": "https://ppid.example.test/path"},
        {"CORS_ORIGINS": "https://ppid.example.test:invalid"},
        {"COOKIE_SECURE": False},
        {"COOKIE_SAMESITE": "lax"},
        {"DATABASE_SSLMODE": "disable"},
        {
            "DATABASE_URL": (
                "postgresql://admin:password@db.example.test/postgres?sslmode=disable"
            )
        },
        {
            "DATABASE_URL": (
                "postgresql://app:password@pooler.example.test/postgres?sslmode=disable"
            ),
            "DATABASE_MIGRATION_URL": (
                "postgresql://owner:password@db.example.test/postgres?sslmode=require"
            ),
        },
        {"DATABASE_URL": "sqlite:///production.db"},
        {
            "DATABASE_URL": (
                "postgresql://app:password@pooler.example.test:6543/postgres"
                "?sslmode=require"
            )
        },
        {"ACCESS_TOKEN_EXPIRE_MINUTES": 0},
        {"DATABASE_POOL_SIZE": 0},
        {"DATABASE_MAX_OVERFLOW": 51},
    ],
)
def test_production_rejects_unsafe_browser_settings(override) -> None:
    with pytest.raises(ValidationError):
        production_settings(**override)
