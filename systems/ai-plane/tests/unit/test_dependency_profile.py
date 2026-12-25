import asyncio
import importlib.util
import json
import re
import shutil
import tomllib
from pathlib import Path

import pytest
from lightrag.parser.external.mineru import client

ROOT = Path(__file__).resolve().parents[2]


def test_adapter_uses_exact_lightrag_release() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    dependencies = project["project"]["dependencies"]

    assert "lightrag-hku==1.5.5" in dependencies
    assert all("offline-llm" not in item and "offline-storage" not in item for item in dependencies)


def test_every_build_input_is_immutable() -> None:
    lock = json.loads((ROOT / "models.lock.json").read_text())

    assert lock["dockerImages"]["postgres:16.16-bookworm"].startswith("sha256:")
    assert lock["dockerImages"]["python:3.13.18-slim-trixie"].startswith("sha256:")
    assert lock["dockerImages"]["vllm/vllm-openai:v0.35.0"].startswith("sha256:")
    assert len(lock["sourceRevisions"]["apache/age"]) == 40
    assert len(lock["sourceRevisions"]["pgvector/pgvector"]) == 40
    assert lock["pythonPackages"]["mineru"]["version"] == "4.4.6"
    assert lock["pythonPackages"]["vllm"]["version"] == "0.35.0"
    assert lock["mineru"]["version"] == "4.4.6"
    assert lock["mineru"]["vllmVersion"] == "0.35.0"
    assert len(lock["mineru"]["opendatalab/MinerU-4_models_torch"]) == 40
    assert len(lock["mineru"]["files"]) == 12
    profile = lock["runtimeProfile"]["mineru"]
    assert profile == {
        "backend": "pipeline",
        "tier": "basic",
        "smallBackend": "torch",
        "device": "cuda",
        "imageAnalysis": False,
        "table": True,
        "formula": True,
    }


def test_lightrag_patch_uses_mineru_v1_tasks_contract() -> None:
    patch = (ROOT / "patches/lightrag-1.5.5-mineru-http-client.patch").read_text()

    assert 'f"{self.local_endpoint}/v1/tasks"' in patch
    assert "f\"{self.local_endpoint}/v1/tasks/{quote(task_id, safe='')}\"" in patch
    assert '"tier": "basic"' in patch
    assert '"ocr_mode": self.local_parse_method' in patch
    assert '"output_formats": ["default"]' in patch
    assert '"file_name": upload_name' in patch
    assert '"bytes": size' in patch
    assert '"sha256sum": sha256sum' in patch
    assert "upload_url" in patch
    assert "client.put(" in patch
    assert 'item.get("result_url")' in patch
    assert "structured_content.json" in patch
    assert "_convert_structured_content" in patch
    assert "CONTENT_LIST_FILENAME" in patch
    assert 'local_backend != "pipeline"' in patch
    assert "MINERU_LOCAL_PARSE_METHOD must be auto, txt, or ocr" in patch
    added = [line for line in patch.splitlines() if line.startswith("+")]
    assert all("hybrid-http-client" not in line for line in added)
    assert all("MINERU_HYBRID_EFFORT" not in line for line in added)
    assert all("lang_list" not in line for line in added)
    assert all("return_content_list" not in line for line in added)


def test_lightrag_patch_hunk_counts_are_valid() -> None:
    patch_lines = (
        (ROOT / "patches/lightrag-1.5.5-mineru-http-client.patch").read_text().splitlines()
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


def test_mineru_lock_keeps_patched_transformers_compatible() -> None:
    requirements = (ROOT / "mineru/requirements.in").read_text().splitlines()
    lock = (ROOT / "mineru/requirements.lock").read_text()
    versions = dict(
        re.findall(r"^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?==([^\s\\]+)", lock, re.MULTILINE)
    )

    def version(name: str) -> tuple[int, ...]:
        return tuple(int(part) for part in versions[name].split("."))

    assert requirements == ["mineru[torch]==4.4.6", "transformers==5.25.0"]
    assert versions["mineru"] == "4.4.6"
    assert versions["transformers"] == "5.25.0"
    assert version("transformers") >= (5, 25, 0)
    assert (2, 4, 0) <= version("huggingface-hub") < (3, 0, 0)
    assert (0, 23, 1) <= version("tokenizers") < (0, 24, 0)
    assert (0, 19, 1) <= version("kernels") < (0, 20, 0)
    assert version("safetensors") >= (0, 8, 0)
    assert version("numpy") >= (1, 17)
    assert version("packaging") >= (20, 0)
    assert version("pyyaml") >= (5, 1)
    assert version("regex") >= (2025, 10, 22)
    assert version("tqdm") >= (4, 60)


def test_mineru_runtime_keeps_pinned_model_dependencies() -> None:
    dockerfile = (ROOT / "mineru/Dockerfile").read_text()

    assert "rm -rf /opt/mineru-packages/transformers*" not in dockerfile
    assert "rm -rf /opt/mineru-packages/huggingface_hub*" not in dockerfile
    assert "rm -rf /opt/mineru-packages/tokenizers*" not in dockerfile
    assert 'sub(/\\[.*$/, "", name)' in dockerfile
    assert 'sub(/==.*$/, "", name)' in dockerfile
    assert "nvidia-[[:alnum:]-]+|cuda-[[:alnum:]-]+" in dockerfile
    assert (
        "onnxruntime"
        not in dockerfile.split("awk", 1)[1].split("> /tmp/mineru-requirements.lock", 1)[0]
    )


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


async def test_mineru_converts_real_patch_output(tmp_path: Path) -> None:
    folder = tmp_path / "lightrag/parser/external/mineru"
    folder.mkdir(parents=True)
    for name in ("cache.py", "client.py"):
        shutil.copyfile(Path(client.__file__).with_name(name), folder / name)
    git = shutil.which("git")
    assert git is not None
    patch = ROOT / "patches/lightrag-1.5.5-mineru-http-client.patch"
    process = await asyncio.create_subprocess_exec(
        git, "apply", "--unidiff-zero", str(patch), cwd=tmp_path
    )
    assert await process.wait() == 0
    spec = importlib.util.spec_from_file_location("patched_client", folder / "client.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    blocks = [
        {"type": "text", "content": "Bab", "bbox": [0.1, 0.2, 0.3, 0.4]},
        {"type": "table", "content": "<table></table>"},
        {"type": "image", "image_source": "images/a.png", "captions": [{"content": "Foto"}]},
        {"type": "equation", "content": "a=b"},
    ]
    source = tmp_path / "structured_content.json"
    source.write_text(json.dumps({"pages": [{"page_idx": 2, "blocks": blocks}]}))
    module._convert_structured_content(tmp_path)
    items = json.loads((tmp_path / "content_list.json").read_text())
    assert items[0] == {"type": "text", "text": "Bab", "page_idx": 2, "bbox": [100, 200, 300, 400]}
    assert items[1]["table_body"] == "<table></table>"
    assert items[2]["image_caption"] == ["Foto"]
    assert items[2]["img_path"] == "images/a.png"
    assert items[3]["text_format"] == "latex"
    assert items[3]["text"] == "a=b"

    for index, invalid in enumerate(("", "{", "{}")):
        invalid_dir = tmp_path / str(index)
        invalid_dir.mkdir()
        (invalid_dir / source.name).write_text(invalid)
        with pytest.raises(RuntimeError, match=r"structured_content.json"):
            module._convert_structured_content(invalid_dir)
        assert not (invalid_dir / "content_list.json").exists()
