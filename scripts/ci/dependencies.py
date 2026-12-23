import argparse
import ast
import asyncio
import json
import re
import shutil
import sys
import tomllib
from pathlib import Path

AI = Path("systems/ai-plane")
SCRIPTS = Path("scripts")
GENERATOR = SCRIPTS / "requirements-lock-generator.lock"
QUALITY = SCRIPTS / "requirements-quality.lock"
LOCKS = (
    GENERATOR,
    QUALITY,
    AI / "requirements.lock",
    AI / "mineru/requirements.lock",
    AI / "release/requirements.lock",
)
DISTRIBUTIONS = {
    "PIL": "pillow",
    "docx": "python-docx",
    "gherkin": "gherkin-official",
    "lightrag": "lightrag-hku",
    "magic": "python-magic",
    "pptx": "python-pptx",
    "pynvml": "nvidia-ml-py",
    "yaml": "pyyaml",
}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def pins(lines: list[str]) -> dict[str, str]:
    packages: dict[str, str] = {}
    for line in lines:
        match = re.fullmatch(r"([\w.-]+)(?:\[[\w.,-]+\])?==([\w.+-]+)", line)
        if match is None:
            raise ValueError(f"Dependensi harus dipin tepat: {line}")
        name = re.sub(r"[-_.]+", "-", match[1]).lower()
        if name in packages:
            raise ValueError(f"Dependensi ganda: {name}")
        packages[name] = match[2]
    if not packages:
        raise ValueError("Daftar dependensi kosong")
    return packages


def locked(path: Path) -> dict[str, str]:
    packages = []
    for line in read(path).replace("\\\n", "").splitlines():
        if not line.strip():
            continue
        requirement, *hashes = line.split()
        if not hashes or not all(
            re.fullmatch(r"--hash=sha256:[a-f0-9]{64}", digest) for digest in hashes
        ):
            raise ValueError(f"{path}: hash SHA-256 tidak valid untuk {requirement}")
        packages.append(requirement)
    return pins(packages)


def imports(files: list[Path]) -> set[str]:
    modules: set[str] = set()
    for file in files:
        for node in ast.walk(ast.parse(read(file), filename=str(file))):
            if isinstance(node, ast.Import):
                modules.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module is not None:
                modules.add(node.module.split(".")[0])
            elif (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "import_module"
            ):
                if (
                    not node.args
                    or not isinstance(node.args[0], ast.Constant)
                    or not isinstance(node.args[0].value, str)
                ):
                    raise ValueError(
                        f"{file}:{node.lineno}: impor dinamis tidak dapat diverifikasi"
                    )
                modules.add(node.args[0].value.split(".")[0])
    return {
        DISTRIBUTIONS.get(name, name.replace("_", "-").lower())
        for name in modules - sys.stdlib_module_names
    }


def compare(scope: str, declared: dict[str, str], resolved: dict[str, str], used: set[str]) -> None:
    missing = used - declared.keys()
    unused = declared.keys() - used
    drift = {name for name, version in declared.items() if resolved.get(name) != version}
    if missing or unused or drift:
        raise ValueError(
            f"{scope}: tidak dideklarasikan {sorted(missing)}, tidak digunakan {sorted(unused)}, lock tidak sesuai {sorted(drift)}"
        )


def verify_python(files: list[Path]) -> None:
    expected = {
        *LOCKS,
        AI / "pyproject.toml",
        *(path.with_suffix(".in") for path in (QUALITY, LOCKS[3], LOCKS[4])),
    }
    manifests = {
        path
        for path in files
        if path.name == "pyproject.toml"
        or re.fullmatch(
            r"requirements.*\.(?:in|lock|txt)|Pipfile(?:\.lock)?|(?:uv|poetry|pdm)\.lock",
            path.name,
            re.IGNORECASE,
        )
    }
    if expected != manifests:
        raise ValueError(f"Inventaris dependensi Python berubah: {sorted(expected ^ manifests)}")
    sources = [path for path in files if path.suffix.lower() in {".py", ".pyi", ".pyw"}]
    groups = {
        "app": AI / "app",
        "tests": AI / "tests",
        "mineru": AI / "mineru",
        "release": AI / "release",
        "scripts": SCRIPTS,
    }
    unknown = [
        path
        for path in sources
        if not any(path.is_relative_to(folder) for folder in groups.values())
    ]
    if unknown:
        raise ValueError(f"Berkas Python tanpa pemilik dependensi: {unknown}")
    used = {
        key: imports([path for path in sources if path.is_relative_to(folder)])
        for key, folder in groups.items()
    }
    generator, quality, adapter, mineru, release = map(locked, LOCKS)
    shared: dict[str, str] = {}
    for lock in (quality, release, adapter):
        for name, version in lock.items():
            if shared.setdefault(name, version) != version:
                raise ValueError(f"Versi paket lintas lock CI berbeda: {name}")
    manifest = tomllib.loads(read(AI / "pyproject.toml"))
    project = manifest["project"]
    runtime = pins(project["dependencies"])
    if not pins(manifest["build-system"]["requires"]).items() <= generator.items():
        raise ValueError("Versi build Python tidak sesuai dengan lock generator")
    if set(project["optional-dependencies"]) != {"test"}:
        raise ValueError("Grup dependensi Python belum diperiksa")
    tests = pins(project["optional-dependencies"]["test"])
    runtime_used = used["app"] - {"app"}
    for name, file, marker in (
        ("ollama", "app/models.py", "from lightrag.llm.ollama import"),
        ("pgvector", "app/models.py", 'vector_storage="PGVectorStorage"'),
        ("python-multipart", "app/main.py", "await request.form("),
        ("langchain-text-splitters", "app/config.py", "legacy-R"),
        ("uvicorn", "adapter.Dockerfile", "import uvicorn"),
    ):
        if marker in read(AI / file):
            runtime_used.add(name)
    compare("adapter", runtime, adapter, runtime_used)
    test_used = used["tests"] - {"app", "tests", "mineru", "release"} - runtime.keys()
    if "asyncio_mode" in manifest["tool"]["pytest"]["ini_options"]:
        test_used.add("pytest-asyncio")
    commands = read(SCRIPTS / "ci/python-quality.mjs")
    if '"ruff"' in commands:
        test_used.add("ruff")
    compare("tests", tests, adapter, test_used)
    tools = used["scripts"]
    for executable in ("ty", "ruff"):
        if f'"{executable}"' in commands:
            tools.add(executable)
    tools.add("pip-audit")
    compare("scripts", pins(read(QUALITY.with_suffix(".in")).splitlines()), quality, tools)
    mineru_requirements = read(groups["mineru"] / "requirements.in").splitlines()
    for requirement in mineru_requirements:
        if requirement.startswith("mineru[torch]=="):
            break
    else:
        raise ValueError("MinerU wajib memakai extra torch")
    base_image_modules = {"torch", "torchvision", "triton"}
    declared_mineru = pins(mineru_requirements)
    for module in used["mineru"] & base_image_modules:
        if module not in mineru:
            raise ValueError(f"Modul base image tanpa pin di lock MinerU: {module}")
        declared_mineru[module] = mineru[module]
    compare("mineru", declared_mineru, mineru, used["mineru"])
    compare(
        "release",
        pins(read(groups["release"] / "requirements.in").splitlines()),
        release,
        used["release"],
    )


def verify_npm(files: list[Path]) -> None:
    workspaces = json.loads(read(Path("package.json")))["workspaces"]
    expected = {
        Path("package.json"),
        Path("package-lock.json"),
        *(Path(name) / "package.json" for name in workspaces),
    }
    manifests = {
        path
        for path in files
        if path.name
        in {
            "package.json",
            "package-lock.json",
            "npm-shrinkwrap.json",
            "yarn.lock",
            "pnpm-lock.yaml",
            "bun.lock",
            "bun.lockb",
        }
    }
    if manifests != expected:
        raise ValueError(f"Inventaris npm berubah: {sorted(manifests ^ expected)}")
    lock = json.loads(read(Path("package-lock.json")))
    packages = lock["packages"]
    if lock["lockfileVersion"] != 3 or not packages:
        raise ValueError("package-lock.json v3 wajib tersedia")
    links = {}
    for folder in ["", *workspaces]:
        manifest = json.loads(read(Path(folder) / "package.json"))
        if folder:
            links["node_modules/" + manifest["name"]] = folder
        for key in (
            "dependencies",
            "optionalDependencies",
            "devDependencies",
            "peerDependencies",
            "workspaces",
        ):
            if manifest.get(key) != packages[folder].get(key):
                raise ValueError(f"{folder}/package.json: {key} tidak sinkron")
    for name, entry in packages.items():
        if name in ("", *workspaces):
            continue
        if entry.get("link") and name in links and entry.get("resolved") == links[name]:
            continue
        if entry.get("inBundle") is True and re.fullmatch(r"[\w.+-]+", entry.get("version", "")):
            continue
        if (
            entry.get("link")
            or not re.fullmatch(
                r"https://registry\.npmjs\.org/[^?#\s]+\.tgz", entry.get("resolved", "")
            )
            or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", entry.get("integrity", ""))
        ):
            raise ValueError(f"Resolusi atau integritas npm tidak valid: {name}")
    if any(packages.get(name, {}).get("resolved") != target for name, target in links.items()):
        raise ValueError("Tautan workspace npm tidak lengkap")


def resolve_executable(name: str) -> str:
    executable = shutil.which(name)
    if executable is None:
        raise RuntimeError(f"Executable tidak tersedia: {name}")
    return executable


async def run_npm_audit() -> int:
    process = await asyncio.create_subprocess_exec(
        resolve_executable("npm"),
        "audit",
        "--package-lock-only",
        "--include=dev",
        "--include=optional",
        "--include=peer",
        "--audit-level=info",
    )
    return await process.wait()


PILLOW_GHSA = "GHSA-rr9w-vmjp-9cg9"
PILLOW_CVE = "CVE-2026-137940"
PILLOW_LOCKS = (AI / "requirements.lock", AI / "mineru/requirements.lock")


def pillow_exception_allowed(metadata: dict[str, object]) -> bool:
    info = metadata.get("info")
    reports = metadata.get("vulnerabilities")
    return bool(
        isinstance(info, dict)
        and info.get("name") == "pillow"
        and info.get("version") == "13.0.0"
        and isinstance(reports, list)
        and any(
            isinstance(report, dict)
            and report.get("id") == PILLOW_GHSA
            and PILLOW_CVE in report.get("aliases", [])
            and report.get("fixed_in") == []
            for report in reports
        )
    )


async def pillow_metadata() -> bytes:
    process = await asyncio.create_subprocess_exec(
        resolve_executable("curl"),
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--compressed",
        "--max-time",
        "30",
        "https://pypi.org/pypi/pillow/json",
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    if process.returncode != 0:
        raise RuntimeError("Metadata Pillow tidak tersedia")
    return stdout


def pillow_exceptions() -> set[Path]:
    eligible = {path for path in PILLOW_LOCKS if locked(path).get("pillow") == "13.0.0"}
    if not eligible:
        return set()
    metadata = json.loads(asyncio.run(pillow_metadata()))
    if not pillow_exception_allowed(metadata):
        print(
            "Pengecualian Pillow tidak aktif. Periksa rilis dan perbarui kedua lock.",
            file=sys.stderr,
        )
        return set()
    print(f"Pengecualian sementara Pillow 13.0.0 {PILLOW_GHSA} ({PILLOW_CVE})", file=sys.stderr)
    return eligible


async def run_pip_audit(lock: Path, exceptions: set[Path]) -> int:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-I",
        "-m",
        "pip_audit",
        "--strict",
        *(["--ignore-vuln", PILLOW_CVE] if lock in exceptions else []),
        "--require-hashes",
        "--disable-pip",
        "--progress-spinner",
        "off",
        "-r",
        str(lock),
    )
    return await process.wait()


async def capture_git_files() -> str:
    process = await asyncio.create_subprocess_exec(
        resolve_executable("git"),
        "ls-files",
        "-coz",
        "--exclude-standard",
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    if process.returncode is not None and process.returncode != 0:
        raise RuntimeError("Perintah git ls-files gagal")
    return stdout.decode("utf-8")


def audit() -> None:
    failed = []
    print("Audit npm", flush=True)
    if asyncio.run(run_npm_audit()):
        failed.append("npm")
    exceptions = pillow_exceptions()
    for lock in LOCKS:
        print(f"Audit {lock}", flush=True)
        if asyncio.run(run_pip_audit(lock, exceptions)):
            failed.append(str(lock))
    if failed:
        raise SystemExit(f"Audit gagal: {', '.join(failed)}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audit", action="store_true")
    parser.add_argument("--pillow-review", action="store_true")
    args = parser.parse_args()
    if args.pillow_review:
        manifest = tomllib.loads(read(AI / "pyproject.toml"))
        if (
            "Pillow==13.0.0" in manifest["project"]["dependencies"]
            and AI / "requirements.lock" in pillow_exceptions()
        ):
            print(PILLOW_GHSA)
        return
    paths = asyncio.run(capture_git_files())
    files = [Path(path) for path in paths.split("\0") if path]
    verify_npm(files)
    verify_python(files)
    print("Integritas dan deklarasi dependensi npm dan Python valid", flush=True)
    if args.audit:
        audit()


if __name__ == "__main__":
    main()
