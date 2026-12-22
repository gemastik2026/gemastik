from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import pytest

MODULE_PATH = Path(__file__).parents[2] / "release" / "verify-runtime-models.py"
SPEC = importlib.util.spec_from_file_location("verify_runtime_models", MODULE_PATH)
assert SPEC is not None
assert SPEC.loader is not None
VERIFY_RUNTIME_MODELS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY_RUNTIME_MODELS)


def _write_lock(path: Path, model_name: str) -> None:
    path.write_text(
        json.dumps(
            {
                "ollama": {
                    model_name: {
                        "digest": "sha256:model",
                        "size": 123,
                    }
                },
                "mineru": {"opendatalab/MinerU-4_models_onnx": "pipeline-revision"},
                "reranker": {"revision": "reranker-revision"},
            }
        )
    )


def test_verify_uses_candidate_lock_before_current_release(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "ai-plane"
    current_release = root / "releases" / "old" / "systems" / "ai-plane"
    candidate_release = root / "releases" / "candidate" / "systems" / "ai-plane"
    current_release.mkdir(parents=True)
    candidate_release.mkdir(parents=True)
    (root / "current").symlink_to("releases/old")

    _write_lock(current_release / "models.lock.json", "gemma4:e4b-it-qat")
    _write_lock(candidate_release / "models.lock.json", "gemma4:26b")

    pipeline = root / "data/models/mineru-pipeline/snapshots/pipeline-revision"
    for required in VERIFY_RUNTIME_MODELS.MINERU_ONNX_REQUIRED_FILES:
        path = pipeline / required
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("model")
    reranker = root / "data/models/bge-reranker-v2-m3/snapshots/reranker-revision"
    reranker.mkdir(parents=True)
    (reranker / "model.safetensors").write_text("model")
    (reranker / "config.json").write_text("{}")

    monkeypatch.setattr(
        VERIFY_RUNTIME_MODELS,
        "ollama_models",
        lambda _url: {"gemma4:26b": {"digest": "sha256:model", "size": 123}},
    )

    VERIFY_RUNTIME_MODELS.verify(
        root,
        "http://unused",
        release_dir=candidate_release,
    )
