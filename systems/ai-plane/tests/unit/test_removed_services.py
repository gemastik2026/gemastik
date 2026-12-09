import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent

FORBIDDEN = [
    "app/evaluator",
    "evaluator.Dockerfile",
    "sandbox-seccomp.json",
    "scripts/compile-sandbox-seccomp.py",
    "tests/unit/evaluator",
    "tests/contract/test_evaluator_api.py",
    "tests/contract/test_evaluator_openapi.py",
]


def test_removed_services_have_no_runtime_artifacts() -> None:
    for relative in FORBIDDEN:
        assert not (ROOT / relative).exists(), f"{relative} still exists"
    for relative in ("compose.yml", ".env.example", "pyproject.toml"):
        text = (ROOT / relative).read_text()
        assert "skill-evaluator" not in text
        assert "evaluator" not in text.replace("gemastik_evaluator", "")


def test_adapter_dependencies_have_no_evaluator_packages() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    deps = " ".join(project["project"]["dependencies"])
    assert "evaluator" not in deps
