import hashlib
import sys
from dataclasses import dataclass
from unittest.mock import MagicMock

import pytest

sys.argv = ["lightrag", "--key", "test-key"]

# LightRAG is not installed in test environments. Patch module-level
# imports in app.documents so unit tests can run independently.
_LIGHTRAG_MODULES = [
    "lightrag",
    "lightrag.api",
    "lightrag.api.routers",
    "lightrag.api.routers.document_routes",
    "lightrag.kg",
    "lightrag.kg.shared_storage",
    "lightrag.llm",
    "lightrag.llm.ollama",
    "lightrag.parser",
    "lightrag.parser.external",
    "lightrag.rerank",
    "lightrag.parser.external.mineru",
    "lightrag.parser.external.mineru.client",
    "lightrag.utils",
    "lightrag.utils_pipeline",
]
for mod_name in _LIGHTRAG_MODULES:
    sys.modules[mod_name] = MagicMock()


class _MinerURawClient:
    def _local_form_data(self) -> dict[str, str]:
        return {
            "lang_list": self.language,
            "backend": self.local_backend,
            "parse_method": self.local_parse_method,
            "formula_enable": str(self.enable_formula).lower(),
            "table_enable": str(self.enable_table).lower(),
            "image_analysis": str(self.local_image_analysis).lower(),
            "start_page_id": str(self.local_start_page_id),
            "end_page_id": str(self.local_end_page_id),
        }


sys.modules["lightrag.parser.external.mineru.client"].MinerURawClient = _MinerURawClient
sys.modules["lightrag.utils"].compute_mdhash_id = lambda value, prefix="": hashlib.md5(
    f"{prefix}{value}".encode()
).hexdigest()
sys.modules["lightrag.utils_pipeline"].input_dir_path = lambda: __import__("pathlib").Path(
    "/tmp/lightrag-inputs"
)


@dataclass
class _QueryParam:
    mode: str = "mix"
    stream: bool = True
    enable_rerank: bool = True
    include_references: bool = False
    user_prompt: str | None = None
    chunk_top_k: int | None = None
    top_k: int | None = None


sys.modules["lightrag"].QueryParam = _QueryParam


@pytest.fixture(autouse=True)
def _patch_lightrag_argv(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.argv", ["lightrag", "--key", "test-key"])
