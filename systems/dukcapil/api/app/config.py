from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str = os.getenv("DATABASE_URL", "sqlite:///./dukcapil.db")
    integration_token: str = os.getenv(
        "DUKCAPIL_INTEGRATION_TOKEN", "development-integration-token"
    )
    admin_username: str = os.getenv("DUKCAPIL_ADMIN_USERNAME", "")
    admin_password: str = os.getenv("DUKCAPIL_ADMIN_PASSWORD", "")
    session_secret: str = os.getenv(
        "DUKCAPIL_SESSION_SECRET", "development-session-secret-change-me-32"
    )
    session_expire_minutes: int = int(os.getenv("DUKCAPIL_SESSION_EXPIRE_MINUTES", "480"))
    cookie_secure: bool = os.getenv("DUKCAPIL_COOKIE_SECURE", "false").lower() == "true"
    cookie_samesite: str = os.getenv("DUKCAPIL_COOKIE_SAMESITE", "lax").lower()
    cookie_domain: str | None = os.getenv("DUKCAPIL_COOKIE_DOMAIN") or None
    document_storage_dir: str = os.getenv("DUKCAPIL_DOCUMENT_STORAGE_DIR", "./documents")
    admin_origins: tuple[str, ...] = tuple(
        origin.strip()
        for origin in os.getenv("DUKCAPIL_ADMIN_ORIGINS", "http://localhost:5175").split(",")
        if origin.strip()
    )
    login_rate_limit_per_minute: int = int(os.getenv("DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE", "10"))


settings = Settings()
