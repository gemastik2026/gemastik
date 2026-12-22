import json
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_adapter_uses_exact_lightrag_release() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    dependencies = project["project"]["dependencies"]

    assert "lightrag-hku[api]==1.5.4" in dependencies
    assert all("offline-llm" not in item and "offline-storage" not in item for item in dependencies)


def test_every_build_input_is_immutable() -> None:
    lock = json.loads((ROOT / "models.lock.json").read_text())

    assert lock["dockerImages"]["postgres:16.6-bookworm"].startswith("sha256:")
    assert len(lock["sourceRevisions"]["apache/age"]) == 40
    assert len(lock["sourceRevisions"]["pgvector/pgvector"]) == 40


def test_lightrag_patch_supports_pipeline_without_forcing_vlm_server() -> None:
    patch = (ROOT / "patches/lightrag-1.5.4-mineru-http-client.patch").read_text()

    assert '"effort": self.hybrid_effort' in patch
    assert '"server_url": self.local_server_url' in patch
    assert '"formula_enable": _bool_form(self.enable_formula)' in patch
    assert '"table_enable": _bool_form(self.enable_table)' in patch
    assert '"image_analysis": _bool_form(self.local_image_analysis)' in patch
    assert 'local_backend == "hybrid-http-client"' in patch
    assert 'local_backend not in ("pipeline", "hybrid-http-client")' in patch
    assert "MINERU_HYBRID_EFFORT" in patch
    assert "MINERU_LOCAL_SERVER_URL" in patch
    assert "http://ai-inference:30000" not in patch
    assert '"effort": "medium"' not in patch
    assert "_" + "gemastik_fast_effort" not in patch


def test_lightrag_patch_hunk_counts_are_valid() -> None:
    patch_lines = (
        (ROOT / "patches/lightrag-1.5.4-mineru-http-client.patch").read_text().splitlines()
    )
    hunk_pattern = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")

    for index, line in enumerate(patch_lines):
        match = hunk_pattern.match(line)
        if match is None:
            continue
        old_count = int(match.group(2) or "1")
        new_count = int(match.group(4) or "1")
        old_seen = 0
        new_seen = 0
        for content in patch_lines[index + 1 :]:
            if content.startswith(("@@ ", "--- ", "+++ ")):
                break
            if content.startswith((" ", "-")):
                old_seen += 1
            if content.startswith((" ", "+")):
                new_seen += 1
        assert old_seen == old_count
        assert new_seen == new_count


def test_mineru_runtime_keeps_pinned_model_dependencies() -> None:
    dockerfile = (ROOT / "mineru/Dockerfile").read_text()

    assert "rm -rf /opt/mineru-packages/transformers*" not in dockerfile
    assert "rm -rf /opt/mineru-packages/huggingface_hub*" not in dockerfile
    assert "rm -rf /opt/mineru-packages/tokenizers*" not in dockerfile


def test_mineru_runtime_has_a_vllm_compatible_dependency_view() -> None:
    dockerfile = (ROOT / "mineru/Dockerfile").read_text()

    assert "cp -al /opt/mineru-packages /opt/mineru-runtime" in dockerfile
    assert "rm -rf /opt/mineru-runtime/transformers*" in dockerfile
    assert "/opt/mineru-runtime/huggingface_hub*" in dockerfile
    assert "/opt/mineru-runtime/tokenizers*" in dockerfile
    assert 'PYTHONPATH="/opt/mineru-packages:${PYTHONPATH}"' not in dockerfile


def test_mineru_runtime_removes_and_guards_against_test_dependencies() -> None:
    dockerfile = (ROOT / "mineru/Dockerfile").read_text()
    lock = (ROOT / "mineru/requirements.lock").read_text()

    uninstall = "python3 -m pip uninstall -y --break-system-packages lmcache pytest"
    assert uninstall in dockerfile
    assert dockerfile.index(uninstall) < dockerfile.index("python3 -m pip install")
    assert "for app_path in /opt/mineru-packages /opt/mineru-runtime; do" in dockerfile
    assert "importlib.util.find_spec(name)" in dockerfile
    for package in ("pytest", "_pytest", "playwright"):
        assert f'"{package}"' in dockerfile
        assert f"{package}*" not in dockerfile
        assert package not in lock
    assert "lmcache" not in lock
    assert "sys.exit(" in dockerfile
    assert "|| exit 1" in dockerfile
