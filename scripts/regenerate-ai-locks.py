import argparse
import asyncio
import shutil
import tempfile
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parent.parent
ROOT = REPOSITORY / "systems" / "ai-plane"
GENERATOR_LOCK = Path(__file__).resolve().with_name("requirements-lock-generator.lock")
PYTHON_313 = (
    "python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7"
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
        "python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016",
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
                    *(
                        [
                            "-e",
                            "PYTHONWARNINGS=ignore:License classifiers are deprecated.:UserWarning:setuptools.dist",
                        ]
                        if directory == ROOT / "mineru"
                        else []
                    ),
                    "-v",
                    f"{temporary}:/work",
                    "-w",
                    "/work",
                    image,
                    "sh",
                    "-ec",
                    'python -m venv /tmp/lock-env; export PATH=/tmp/lock-env/bin:$PATH; pip install --require-hashes -r requirements-lock-generator.lock; exec pip-compile "$@"',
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
