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
]
for mod_name in _LIGHTRAG_MODULES:
    sys.modules[mod_name] = MagicMock()

sys.modules["lightrag.utils"].compute_mdhash_id = lambda value, prefix="": hashlib.md5(
    f"{prefix}{value}".encode()
).hexdigest()


@dataclass
class _QueryParam:
    mode: str = "mix"
    stream: bool = True
    enable_rerank: bool = True
    include_references: bool = False


sys.modules["lightrag"].QueryParam = _QueryParam


@pytest.fixture(autouse=True)
def _patch_lightrag_argv(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.argv", ["lightrag", "--key", "test-key"])
