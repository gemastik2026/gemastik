from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).parents[2] / "release" / "verify-runtime-models.py"
SPEC = importlib.util.spec_from_file_location("verify_runtime_models", MODULE_PATH)
assert SPEC is not None
assert SPEC.loader is not None
VERIFY_RUNTIME_MODELS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY_RUNTIME_MODELS)


MANIFEST_PATHS = tuple(f"Layout/PP-DocLayoutV2/file-{index}.json" for index in range(12))


def _write_lock(path: Path, model_name: str) -> None:
    entry = {
        "bytes": 2,
        "sha256": "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    }
    path.write_text(
        json.dumps(
            {
                "ollama": {model_name: {"digest": "sha256:model", "size": 123}},
                "mineru": {
                    "opendatalab/MinerU-4_models_torch": "a" * 40,
                    "files": dict.fromkeys(MANIFEST_PATHS, entry),
                },
                "reranker": {"revision": "b" * 40},
            }
        )
    )


def _make_snapshot(root: Path, files: dict[str, bytes]) -> Path:
    snapshot = root / "data/models/mineru-pipeline/snapshots" / ("a" * 40)
    for relative, content in files.items():
        path = snapshot / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(0o640)
        for parent in path.parents:
            if parent == snapshot:
                break
            parent.chmod(0o750)
    snapshot.chmod(0o750)
    return snapshot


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

    _make_snapshot(root, dict.fromkeys(MANIFEST_PATHS, b"{}"))
    reranker = root / "data/models/bge-reranker-v2-m3/snapshots" / ("b" * 40)
    reranker.mkdir(parents=True)
    (reranker / "model.safetensors").write_text("model")
    (reranker / "config.json").write_text("{}")

    monkeypatch.setattr(
        VERIFY_RUNTIME_MODELS,
        "ollama_models",
        lambda _url: {"gemma4:26b": {"digest": "sha256:model", "size": 123}},
    )

    VERIFY_RUNTIME_MODELS.verify(root, "http://unused", release_dir=candidate_release)


def test_verify_rejects_corrupt_partial_and_unsafe_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "ai-plane"
    release = root / "systems" / "ai-plane"
    release.mkdir(parents=True)
    _write_lock(release / "models.lock.json", "gemma4:26b")
    snapshot = _make_snapshot(root, dict.fromkeys(MANIFEST_PATHS, b"{}"))
    reranker = root / "data/models/bge-reranker-v2-m3/snapshots" / ("b" * 40)
    reranker.mkdir(parents=True)
    (reranker / "model.safetensors").write_text("model")
    (reranker / "config.json").write_text("{}")
    monkeypatch.setattr(
        VERIFY_RUNTIME_MODELS,
        "ollama_models",
        lambda _url: {"gemma4:26b": {"digest": "sha256:model", "size": 123}},
    )

    target = snapshot.joinpath(MANIFEST_PATHS[0])
    target.write_bytes(b"[] ")
    with pytest.raises(RuntimeError, match="size mismatch"):
        VERIFY_RUNTIME_MODELS.verify(root, "http://unused", release_dir=release)

    target.write_bytes(b"{}")
    target.unlink()
    with pytest.raises(RuntimeError, match="missing required file"):
        VERIFY_RUNTIME_MODELS.verify(root, "http://unused", release_dir=release)

    target.write_bytes(b"{}")
    target.chmod(0o666)
    with pytest.raises(RuntimeError, match="unsafe file permissions"):
        VERIFY_RUNTIME_MODELS.verify(root, "http://unused", release_dir=release)
