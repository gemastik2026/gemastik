from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class EvaluatorSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="forbid")

    active_session_limit: Literal[1] = 1
    run_concurrency_limit: Literal[2] = 2
    idle_timeout_seconds: Literal[1800] = 1800
    absolute_timeout_seconds: Literal[28800] = 28800
    confirmation_timeout_seconds: Literal[900] = 900
    evaluator_working_dir: Path = Path("/var/lib/skill-evaluator")
    platform_callback_audience: str = "skill-evaluation-callback"
    platform_callback_base_url: AnyHttpUrl = "http://platform-web:3000"

    postgres_host: str = Field(default="lightrag-postgres", alias="POSTGRES_HOST")
    postgres_port: int = Field(default=5432, alias="POSTGRES_PORT")
    postgres_user: str = Field(default="lightrag", alias="POSTGRES_USER")
    postgres_password: str = Field(alias="POSTGRES_PASSWORD")
    postgres_database: str = Field(default="lightrag", alias="POSTGRES_DATABASE")
    ollama_url: AnyHttpUrl = Field(default="http://host.docker.internal:11434", alias="AI_PLANE_OLLAMA_URL")
    service_token: str = Field(alias="AI_PLANE_SERVICE_TOKEN", min_length=32)
    signing_secret: str = Field(alias="AI_PLANE_SIGNING_SECRET")
