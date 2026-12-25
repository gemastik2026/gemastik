import argparse
import asyncio
import shutil
import tempfile
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parent.parent
ROOT = REPOSITORY / "systems" / "ai-plane"
GENERATOR_LOCK = Path(__file__).resolve().with_name("requirements-lock-generator.lock")
PYTHON_313 = (
    "python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f"
)
TARGETS = [
    (GENERATOR_LOCK.parent, "requirements-quality.in", PYTHON_313, ["--no-strip-extras"]),
    (ROOT / "release", "requirements.in", PYTHON_313, ["--no-strip-extras"]),
    (
        ROOT,
        "pyproject.toml",
        PYTHON_313,
        ["--extra=test", "--strip-extras"],
    ),
    (
        ROOT / "mineru",
        "requirements.in",
        "python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14",
        ["--no-strip-extras"],
    ),
]


async def run_command(command: list[str]) -> int:
    executable = shutil.which(command[0])
    if executable is None:
        raise RuntimeError(f"Executable tidak tersedia: {command[0]}")
    process = await asyncio.create_subprocess_exec(
        executable,
        "run",
        *command[2:],
    )
    return await process.wait()


def regenerate(directory: Path, source: str, image: str, extra: list[str], check: bool) -> None:
    lock = directory / (
        "requirements.lock" if source == "pyproject.toml" else Path(source).with_suffix(".lock")
    )
    with tempfile.TemporaryDirectory(prefix="quality-lock-") as staging:
        temporary = Path(staging)
        shutil.copyfile(directory / source, temporary / source)
        if check or lock.exists():
            shutil.copyfile(lock, temporary / lock.name)
        shutil.copyfile(GENERATOR_LOCK, temporary / GENERATOR_LOCK.name)
        status = asyncio.run(
            run_command(
                [
                    "docker",
                    "run",
                    "--rm",
                    "-e",
                    "PYTHONWARNINGS=error::DeprecationWarning",
                    "-e",
                    "EXTRA_WARNING_FILTER=ignore:License classifiers are deprecated.:UserWarning:setuptools.dist",
                    "-v",
                    f"{temporary}:/work",
                    "-w",
                    "/work",
                    image,
                    "sh",
                    "-ec",
                    'python -m venv /tmp/lock-env; export PATH=/tmp/lock-env/bin:$PATH; python -W "ignore:check_hostname requires server_hostname:DeprecationWarning" -m pip install --require-hashes -r requirements-lock-generator.lock; export PYTHONWARNINGS="$PYTHONWARNINGS,${EXTRA_WARNING_FILTER}"; exec python -W "ignore:check_hostname requires server_hostname:DeprecationWarning" /tmp/lock-env/bin/pip-compile "$@"',
                    "pip-compile",
                    "--allow-unsafe",
                    "--no-header",
                    "--no-annotate",
                    "--generate-hashes",
                    f"--output-file={lock.name}",
                    *extra,
                    source,
                ]
            )
        )
        if status:
            raise RuntimeError(f"Generator lock gagal untuk {source}")
        lines = (temporary / lock.name).read_text(encoding="utf8").splitlines()
        result = (
            "\n".join(
                line
                for line in lines
                if line
                != "# The following packages are considered to be unsafe in a requirements file:"
            )
            + "\n"
        )
        if any(line.lstrip().startswith("#") for line in result.splitlines()):
            raise RuntimeError("Unexpected generator comments")
        if check:
            if result != lock.read_text(encoding="utf8"):
                raise RuntimeError(
                    f"Lockfile differs from generator: {lock.relative_to(REPOSITORY)}"
                )
        else:
            lock.write_bytes(result.encode())
        print(lock.relative_to(REPOSITORY), "verified" if check else "regenerated", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for target in TARGETS:
        regenerate(*target, args.check)


if __name__ == "__main__":
    main()
