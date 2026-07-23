"""Application configuration.

Secrets deliberately have no repository default.  The application validates the
JWT secret when authentication is used and at production startup.
"""

import os
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL, make_url


class Settings(BaseSettings):
    DATABASE_URL: str | None = None
    DATABASE_MIGRATION_URL: str | None = None
    POSTGRES_HOST: str | None = None
    POSTGRES_PORT: int = Field(default=5432, ge=1, le=65_535)
    POSTGRES_DB: str | None = None
    POSTGRES_USER: str | None = None
    POSTGRES_PASSWORD: str | None = None
    DATABASE_SSLMODE: Literal[
        "disable", "allow", "prefer", "require", "verify-ca", "verify-full"
    ] = "require"
    DATABASE_POOL_SIZE: int = Field(default=5, ge=1, le=50)
    DATABASE_MAX_OVERFLOW: int = Field(default=5, ge=0, le=50)
    DATABASE_POOL_TIMEOUT_SECONDS: int = Field(default=30, ge=1, le=120)
    DATABASE_POOL_RECYCLE_SECONDS: int = Field(default=1_800, ge=60, le=86_400)
    DATABASE_CONNECT_TIMEOUT_SECONDS: int = Field(default=10, ge=1, le=60)
    SECRET_KEY: str | None = None
    ALGORITHM: Literal["HS256", "HS384", "HS512"] = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(default=30, ge=1, le=10_080)

    ENVIRONMENT: Literal["development", "test", "production"] = "development"
    CORS_ORIGINS: str = (
        "http://localhost:5173,http://localhost:5174,"
        "http://localhost:8000,http://localhost"
    )
    COOKIE_SECURE: bool = False
    COOKIE_SAMESITE: Literal["lax", "strict", "none"] = "strict"
    COOKIE_DOMAIN: str | None = None

    FIRST_ADMIN_USERNAME: str | None = None
    FIRST_ADMIN_PASSWORD: str | None = None
    UPLOAD_DIR: Path = Field(
        default_factory=lambda: Path("/tmp/uploads")
        if os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME")
        else Path("uploads")
    )

    PPID_INTEGRATION_TOKEN: str | None = Field(default=None, min_length=32)
    PPID_INTEGRATION_RATE_PER_MINUTE: int = 60
    PPID_INTEGRATION_BURST: int = 10

    model_config = SettingsConfigDict(
        env_file=(".env.local", ".env"),
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )

    @field_validator(
        "DATABASE_URL",
        "DATABASE_MIGRATION_URL",
        "POSTGRES_HOST",
        "POSTGRES_DB",
        "POSTGRES_USER",
        "POSTGRES_PASSWORD",
        "COOKIE_DOMAIN",
        "FIRST_ADMIN_USERNAME",
        "FIRST_ADMIN_PASSWORD",
        mode="before",
    )
    @classmethod
    def empty_string_is_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @model_validator(mode="after")
    def validate_browser_security(self) -> "Settings":
        origins = self.cors_origins
        if not origins or any("*" in origin for origin in origins):
            raise ValueError("CORS_ORIGINS wajib berisi origin eksplisit, bukan wildcard")
        for origin in origins:
            parsed = urlsplit(origin)
            try:
                parsed.port
            except ValueError as exc:
                raise ValueError("Port pada CORS origin tidak valid") from exc
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.path
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError(
                    "Setiap CORS origin wajib berupa origin http(s) tanpa path"
                )
        if self.ENVIRONMENT == "production":
            if any(not origin.startswith("https://") for origin in origins):
                raise ValueError("CORS_ORIGINS production wajib menggunakan HTTPS")
            if not self.COOKIE_SECURE:
                raise ValueError("COOKIE_SECURE wajib aktif di production")
            if self.COOKIE_SAMESITE != "strict":
                raise ValueError("COOKIE_SAMESITE wajib strict di production")
            connection_kinds = [False]
            if self.DATABASE_MIGRATION_URL:
                connection_kinds.append(True)
            for migration in connection_kinds:
                try:
                    database_url = make_url(
                        self.database_connection_url(migration=migration)
                    )
                except Exception as exc:
                    raise ValueError("Konfigurasi database production tidak lengkap") from exc
                label = "migrasi" if migration else "runtime"
                if database_url.get_backend_name() != "postgresql":
                    raise ValueError(
                        f"Database {label} production wajib PostgreSQL"
                    )
                sslmode = str(database_url.query.get("sslmode", ""))
                if sslmode not in {"require", "verify-ca", "verify-full"}:
                    raise ValueError(
                        f"Koneksi PostgreSQL {label} production wajib menggunakan SSL"
                    )
                if database_url.port == 6543:
                    raise ValueError(
                        "Gunakan direct connection atau Supavisor session mode port "
                        "5432; transaction pooler 6543 tidak didukung"
                    )
        return self

    @property
    def cors_origins(self) -> list[str]:
        origins = [
            origin.strip().rstrip("/")
            for origin in self.CORS_ORIGINS.split(",")
            if origin.strip()
        ]
        vercel_url = os.environ.get("VERCEL_URL")
        if vercel_url:
            origins.append(f"https://{vercel_url}")
            origins.append(f"http://{vercel_url}")
        return origins

    def require_secret_key(self) -> str:
        if not self.SECRET_KEY or len(self.SECRET_KEY) < 32:
            raise RuntimeError("SECRET_KEY wajib diatur dan minimal 32 karakter")
        return self.SECRET_KEY

    def database_connection_url(self, *, migration: bool = False) -> str:
        """Build a psycopg SQLAlchemy URL without interpolating credentials.

        Supabase's dashboard may return a plain ``postgresql://`` URL. Normalize
        it to psycopg 3, which is the only PostgreSQL driver installed here.
        Alembic can optionally use a direct migration URL while the long-lived
        API uses the Supavisor session pooler.
        """
        source_url = self.DATABASE_MIGRATION_URL if migration else None
        source_url = source_url or self.DATABASE_URL
        if source_url:
            url = make_url(source_url)
            if url.drivername in {"postgres", "postgresql"}:
                url = url.set(drivername="postgresql+psycopg")
        else:
            values = {
                "host": self.POSTGRES_HOST,
                "database": self.POSTGRES_DB,
                "username": self.POSTGRES_USER,
                "password": self.POSTGRES_PASSWORD,
            }
            missing = [key for key, value in values.items() if not value]
            if missing:
                raise RuntimeError(
                    "Atur DATABASE_URL atau seluruh POSTGRES_HOST/DB/USER/PASSWORD "
                    f"(kurang: {', '.join(missing)})"
                )
            url = URL.create(
                "postgresql+psycopg",
                username=self.POSTGRES_USER,
                password=self.POSTGRES_PASSWORD,
                host=self.POSTGRES_HOST,
                port=self.POSTGRES_PORT,
                database=self.POSTGRES_DB,
            )

        if url.get_backend_name() == "postgresql" and "sslmode" not in url.query:
            url = url.update_query_dict({"sslmode": self.DATABASE_SSLMODE})
        return url.render_as_string(hide_password=False)


settings = Settings()
