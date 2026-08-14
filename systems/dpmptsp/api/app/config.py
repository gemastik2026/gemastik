from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str = os.getenv("DATABASE_URL", "sqlite:///./dpmptsp.db")
    integration_token: str = os.getenv("DPMPTSP_INTEGRATION_TOKEN", "development-integration-token")
    officer_token: str = os.getenv("DPMPTSP_OFFICER_TOKEN", "development-officer-token")


settings = Settings()
