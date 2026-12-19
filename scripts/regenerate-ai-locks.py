import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "systems" / "ai-plane"
GENERATOR_LOCK = Path(__file__).resolve().with_name("requirements-lock-generator.lock")
TARGETS = [
    (
        ROOT,
        "pyproject.toml",
        "python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7",
        ["--extra=test", "--strip-extras"],
    ),
    (
        ROOT / "mineru",
        "requirements.in",
        "python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016",
        [],
    ),
]


def regenerate(directory: Path, source: str, image: str, extra: list[str], check: bool):
    lock = directory / "requirements.lock"
    with tempfile.TemporaryDirectory(prefix="quality-lock-") as staging:
        temporary = Path(staging)
        shutil.copyfile(directory / source, temporary / source)
        shutil.copyfile(lock, temporary / lock.name)
        shutil.copyfile(GENERATOR_LOCK, temporary / GENERATOR_LOCK.name)
        subprocess.run(
            [
                "docker",
                "run",
                "--rm",
                "-v",
                f"{temporary}:/work",
                "-w",
                "/work",
                image,
                "sh",
                "-ec",
                'pip install --quiet --require-hashes -r requirements-lock-generator.lock; exec pip-compile "$@"',
                "pip-compile",
                "--allow-unsafe",
                "--no-header",
                "--no-annotate",
                "--generate-hashes",
                "--output-file=requirements.lock",
                *extra,
                source,
            ],
            check=True,
        )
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
                    f"Lockfile differs from generator: {lock.relative_to(ROOT)}"
                )
        else:
            lock.write_bytes(result.encode())
        print(lock.relative_to(ROOT), "verified" if check else "regenerated")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for target in TARGETS:
        regenerate(*target, args.check)


if __name__ == "__main__":
    main()
