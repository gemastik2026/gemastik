import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field, SecretStr, ValidationInfo, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LIGHTRAG_COMMIT = "9a45b64c2ee25b1d806e90db926a8af37480bb16"
MODELS_LOCK_PATH = Path(__file__).resolve().parent.parent / "models.lock.json"
MODELS_LOCK_SHA256 = hashlib.sha256(MODELS_LOCK_PATH.read_bytes()).hexdigest()
ROLE_PROFILE = {
    "extract": {
        "model": "gemma4:e4b-it-qat",
        "thinking": False,
        "num_ctx": 8192,
        "max_output": 768,
    },
    "query": {
        "model": "gemma4:e2b-it-bf16",
        "thinking": True,
        "num_ctx": 32768,
        "max_output": 4096,
    },
    "keyword": {
        "model": "gemma4:e2b-it-bf16",
        "thinking": False,
        "num_ctx": 8192,
        "max_output": 512,
    },
    "vlm": {
        "model": "gemma4:e4b-it-qat",
        "thinking": False,
        "num_ctx": 8192,
        "max_output": 1024,
    },
}


def load_models_lock() -> dict[str, object]:
    return json.loads(MODELS_LOCK_PATH.read_text())


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="forbid")

    api_version: Literal["1"] = "1"
    schema_version: Literal[1] = 1
    service_token: SecretStr = Field(alias="AI_PLANE_SERVICE_TOKEN", min_length=32)
    signing_secret: SecretStr = Field(alias="AI_PLANE_SIGNING_SECRET")

    ollama_url: AnyHttpUrl = Field(
        default="http://host.docker.internal:11434", alias="AI_PLANE_OLLAMA_URL"
    )
    mineru_url: AnyHttpUrl = Field(
        default="http://mineru-api:8000", alias="MINERU_LOCAL_ENDPOINT"
    )
    mineru_local_server_url: AnyHttpUrl = Field(
        default="http://ai-inference:30000", alias="MINERU_LOCAL_SERVER_URL"
    )
    rerank_url: AnyHttpUrl = Field(
        default="http://ai-inference:8001/v1/rerank", alias="AI_PLANE_RERANK_URL"
    )
    working_dir: Path = Field(default=Path("/var/lib/lightrag"), alias="AI_PLANE_WORKING_DIR")

    postgres_host: str = Field(default="lightrag-postgres", alias="POSTGRES_HOST")
    postgres_port: int = Field(default=5432, alias="POSTGRES_PORT")
    postgres_user: str = Field(default="lightrag", alias="POSTGRES_USER")
    postgres_password: SecretStr = Field(alias="POSTGRES_PASSWORD")
    postgres_database: str = Field(default="lightrag", alias="POSTGRES_DATABASE")
    postgres_max_connections: int = Field(default=20, ge=8, le=40)

    extract_model: Literal["gemma4:e4b-it-qat"] = "gemma4:e4b-it-qat"
    query_model: Literal["gemma4:e2b-it-bf16"] = "gemma4:e2b-it-bf16"
    keyword_model: Literal["gemma4:e2b-it-bf16"] = "gemma4:e2b-it-bf16"
    vlm_model: Literal["gemma4:e4b-it-qat"] = "gemma4:e4b-it-qat"
    embedding_model: Literal["bge-m3"] = "bge-m3"
    embedding_dimensions: Literal[1024] = 1024
    embedding_prefix_policy: Literal["none"] = "none"
    reranker_model: Literal["BAAI/bge-reranker-v2-m3"] = "BAAI/bge-reranker-v2-m3"
    query_mode: Literal["mix"] = "mix"
    parser_rules: Literal[
        "pdf:mineru-iteP,png:mineru-iteP,jpg:mineru-iteP,jpeg:mineru-iteP,"
        "webp:mineru-iteP,docx:mineru-iteP,pptx:mineru-iteP,xlsx:mineru-iteP,"
        "*:legacy-R"
    ] = (
        "pdf:mineru-iteP,png:mineru-iteP,jpg:mineru-iteP,jpeg:mineru-iteP,"
        "webp:mineru-iteP,docx:mineru-iteP,pptx:mineru-iteP,xlsx:mineru-iteP,"
        "*:legacy-R"
    )
    mineru_api_mode: Literal["local"] = Field(default="local", alias="MINERU_API_MODE")
    mineru_local_backend: Literal["hybrid-http-client"] = Field(
        default="hybrid-http-client", alias="MINERU_LOCAL_BACKEND"
    )
    mineru_hybrid_effort: Literal["high"] = Field(
        default="high", alias="MINERU_HYBRID_EFFORT"
    )
    mineru_local_image_analysis: bool = Field(
        default=True, alias="MINERU_LOCAL_IMAGE_ANALYSIS"
    )
    mineru_enable_table: Literal[True] = Field(default=True, alias="MINERU_ENABLE_TABLE")
    mineru_enable_formula: Literal[True] = Field(default=True, alias="MINERU_ENABLE_FORMULA")
    vlm_process_enable: Literal[True] = Field(default=True, alias="VLM_PROCESS_ENABLE")
    workspace_cache_limit: int = Field(default=16, ge=1, le=128)
    query_limit: Literal[5] = 5
    ingestion_limit: Literal[1] = 1
    # The query model may need longer than the initial retrieval pass to
    # generate a grounded response.  Keep the cap bounded, but do not abort a
    # valid response after the former 20-second window.
    query_timeout_seconds: int = Field(default=90, ge=1, le=120)
    parse_timeout_seconds: int = Field(default=900, ge=60, le=900)
    max_file_bytes: Literal[20971520] = 20 * 1024 * 1024
    max_pdf_pages: Literal[500] = 500
    max_pdf_images: Literal[1000] = 1000
    max_image_pixels: Literal[25000000] = 25_000_000
    parse_artifact_ttl_seconds: int = Field(default=86400, alias="AI_PLANE_PARSE_ARTIFACT_TTL_SECONDS", ge=3600, le=2592000)

    @field_validator(
        "mineru_local_image_analysis",
        "mineru_enable_table",
        "mineru_enable_formula",
        "vlm_process_enable",
        mode="before",
    )
    @classmethod
    def validate_bool_literals(cls, value: object) -> object:
        if isinstance(value, str):
            if value.lower() in ("true", "1", "yes"):
                return True
            if value.lower() in ("false", "0", "no"):
                return False
        return value

    @field_validator("signing_secret")
    @classmethod
    def validate_base64_key(cls, value: SecretStr) -> SecretStr:
        import base64

        try:
            decoded = base64.b64decode(value.get_secret_value(), validate=True)
        except ValueError as error:
            raise ValueError("must be base64") from error
        if len(decoded) != 32:
            raise ValueError("must decode to 32 bytes")
        return value

    @field_validator(
        "ollama_url",
        "mineru_url",
        "mineru_local_server_url",
        "rerank_url",
    )
    @classmethod
    def validate_internal_url(
        cls,
        value: AnyHttpUrl,
        info: ValidationInfo,
    ) -> AnyHttpUrl:
        loopback = {"localhost", "127.0.0.1"}
        allowed_by_field = {
            "ollama_url": loopback | {"host.docker.internal"},
            "mineru_url": loopback | {"mineru-api"},
            "mineru_local_server_url": loopback | {"ai-inference"},
            "rerank_url": loopback | {"ai-inference"},
        }
        if value.host not in allowed_by_field[info.field_name]:
            raise ValueError("model endpoints must be local or internal")
        return value

    @property
    def pipeline_hash(self) -> str:
        payload = {
            "lightrag_commit": LIGHTRAG_COMMIT,
            "storage": ["PGKVStorage", "PGVectorStorage", "PGGraphStorage", "PGDocStatusStorage"],
            "models": model_profile_values(self),
            "role_options": {
                **ROLE_PROFILE,
                "reranker": {
                    "enabled": True,
                    "chunking": True,
                    "max_tokens_per_doc": 480,
                },
            },
            "parser_rules": self.parser_rules,
            "mineru": {
                "api_mode": self.mineru_api_mode,
                "local_backend": self.mineru_local_backend,
                "hybrid_effort": self.mineru_hybrid_effort,
                "image_analysis": self.mineru_local_image_analysis,
                "table": self.mineru_enable_table,
                "formula": self.mineru_enable_formula,
            },
            "vlm_process_enable": self.vlm_process_enable,
            "models_lock_sha256": MODELS_LOCK_SHA256,
            "query_mode": self.query_mode,
        }
        return hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()

    def embedding_fingerprint(self, model_digest: str) -> str:
        value = f"{self.embedding_model}:{model_digest}:1024:{self.embedding_prefix_policy}"
        return hashlib.sha256(value.encode()).hexdigest()


def model_profile_values(settings: Settings) -> dict[str, object]:
    return {
        "extract": settings.extract_model,
        "query": settings.query_model,
        "keyword": settings.keyword_model,
        "vlm": settings.vlm_model,
        "embedding": {
            "model": settings.embedding_model,
            "dimensions": settings.embedding_dimensions,
            "prefix_policy": settings.embedding_prefix_policy,
        },
        "reranker": settings.reranker_model,
    }


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
