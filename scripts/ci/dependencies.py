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
        "infra": Path("infra/ephemeral-staging"),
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
    commands = read(SCRIPTS / "ci/python-quality.ts")
    if '"ruff"' in commands:
        test_used.add("ruff")
    compare("tests", tests, adapter, test_used)
    tools = used["scripts"]
    for executable in ("ty", "ruff"):
        if f'"{executable}"' in commands:
            tools.add(executable)
    tools.add("pip-audit")
    compare("scripts", pins(read(QUALITY.with_suffix(".in")).splitlines()), quality, tools)
    if used["infra"]:
        raise ValueError(
            f"Berkas Python infra/ephemeral-staging wajib hanya stdlib: {sorted(used['infra'])}"
        )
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
        Path("packages/mcp-apps/scripts/package.json"),
        Path("infra/ephemeral-staging/package.json"),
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


Finding = tuple[str, str, list[str], list[str]]


def parse_audit_json(stdout: bytes, returncode: int | None, tool: str) -> dict[str, object]:
    try:
        report = json.loads(stdout)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise RuntimeError(f"Laporan {tool} bukan JSON valid") from error
    if returncode not in (0, 1) or not isinstance(report, dict) or "error" in report:
        raise RuntimeError(f"Pemindai gagal untuk {tool}")
    vulnerabilities = report.get("vulnerabilities")
    dependencies = report.get("dependencies")
    if returncode != 0 and not (
        (isinstance(vulnerabilities, dict) and vulnerabilities)
        or (
            isinstance(dependencies, list)
            and any(isinstance(package, dict) and package.get("vulns") for package in dependencies)
        )
    ):
        raise RuntimeError("Pemindai gagal tanpa laporan kerentanan")
    return dict(report)


async def npm_audit_json() -> dict[str, object]:
    process = await asyncio.create_subprocess_exec(
        resolve_executable("npm"),
        "audit",
        "--package-lock-only",
        "--include=dev",
        "--include=optional",
        "--include=peer",
        "--audit-level=info",
        "--json",
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    return parse_audit_json(stdout, process.returncode, "npm")


async def pip_audit_json(lock: Path) -> dict[str, object]:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-I",
        "-m",
        "pip_audit",
        "--strict",
        "--require-hashes",
        "--disable-pip",
        "--progress-spinner",
        "off",
        "--format",
        "json",
        "-r",
        str(lock),
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    return parse_audit_json(stdout, process.returncode, "pip-audit")


def pip_findings(report: dict[str, object]) -> list[Finding]:
    findings: list[Finding] = []
    packages = report.get("dependencies")
    if not isinstance(packages, list) or not packages:
        raise ValueError("Laporan pip-audit kosong")
    for package in packages:
        if not isinstance(package, dict):
            raise ValueError("Format paket pip-audit tidak valid")
        name = f"{package.get('name')}@{package.get('version')}"
        if not all(
            isinstance(package.get(key), str) and package[key] for key in ("name", "version")
        ):
            raise ValueError(f"Identitas paket pip-audit tidak valid: {name}")
        vulns = package.get("vulns")
        if not isinstance(vulns, list):
            raise ValueError(f"Daftar kerentanan {name} tidak valid")
        for vuln in vulns:
            if not isinstance(vuln, dict) or not isinstance(vuln.get("id"), str) or not vuln["id"]:
                raise ValueError(f"Kerentanan {name} tidak valid")
            fixes = vuln.get("fix_versions")
            if not isinstance(fixes, list) or not all(isinstance(v, str) and v for v in fixes):
                raise ValueError(f"Versi perbaikan {name} tidak valid")
            aliases = vuln.get("aliases", [])
            if not isinstance(aliases, list) or not all(
                isinstance(alias, str) for alias in aliases
            ):
                raise ValueError(f"Alias {name} tidak valid")
            findings.append((name, vuln["id"], fixes, aliases))
    return findings


async def npm_fixes(advisory: str, name: str) -> list[str]:
    if not re.fullmatch(r"GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}", advisory):
        raise ValueError(f"Advisory npm tidak dapat diverifikasi: {advisory}")
    process = await asyncio.create_subprocess_exec(
        resolve_executable("curl"),
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--max-time",
        "30",
        f"https://api.github.com/advisories/{advisory}",
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    if process.returncode != 0:
        raise RuntimeError(f"Metadata {advisory} tidak tersedia")
    try:
        metadata = json.loads(stdout)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise ValueError(f"Metadata {advisory} bukan JSON valid") from error
    if not isinstance(metadata, dict) or metadata.get("ghsa_id") != advisory:
        raise ValueError(f"Metadata {advisory} tidak cocok untuk {name}")
    vulnerabilities = metadata.get("vulnerabilities")
    if not isinstance(vulnerabilities, list):
        raise ValueError(f"Metadata {advisory} tidak lengkap")
    matched = False
    versions: list[str] = []
    for entry in vulnerabilities:
        if not isinstance(entry, dict) or not isinstance(entry.get("package"), dict):
            raise ValueError(f"Metadata {advisory} rusak")
        package = entry["package"]
        if package.get("ecosystem") != "npm" or package.get("name") != name:
            continue
        matched = True
        version = entry.get("first_patched_version")
        if version is not None and (not isinstance(version, str) or not version):
            raise ValueError(f"Versi perbaikan {advisory} tidak valid")
        if version:
            versions.append(version)
    if not matched:
        raise ValueError(f"Metadata {advisory} tidak cocok untuk {name}")
    return versions


async def npm_findings(report: dict[str, object]) -> list[Finding]:
    packages = report.get("vulnerabilities")
    if report.get("auditReportVersion") != 2 or not isinstance(packages, dict):
        raise ValueError("Format npm audit tidak valid")
    findings: list[Finding] = []
    for name, package in packages.items():
        if not isinstance(name, str) or not isinstance(package, dict):
            raise ValueError("Format paket npm audit tidak valid")
        via_list = package.get("via")
        if not isinstance(via_list, list):
            raise ValueError(f"Daftar advisory {name} tidak valid")
        fix = package.get("fixAvailable")
        for via in via_list:
            if isinstance(via, str):
                if via not in packages:
                    raise ValueError(f"Rujukan advisory npm hilang: {via}")
                continue
            if not isinstance(via, dict) or not isinstance(via.get("url"), str):
                raise ValueError(f"Format advisory npm tidak valid: {name}")
            advisory = via["url"].rsplit("/", 1)[-1]
            if fix is False:
                versions = await npm_fixes(advisory, name)
            elif fix is True:
                versions = ["npm audit fix"]
            elif isinstance(fix, dict) and isinstance(fix.get("version"), str) and fix["version"]:
                versions = [fix["version"]]
            else:
                raise ValueError(f"Status perbaikan {name} tidak valid")
            findings.append((name, advisory, versions, []))
    if packages and not findings:
        raise ValueError("Advisory npm tidak lengkap")
    return findings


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


async def audit(review_output: Path | None) -> None:
    print("Audit npm", flush=True)
    npm = await npm_audit_json()
    findings = await npm_findings(npm)
    for lock in LOCKS:
        print(f"Audit {lock}", flush=True)
        report = await pip_audit_json(lock)
        findings.extend(pip_findings(report))

    enforce_audit(findings, review_output)


def enforce_audit(findings: list[Finding], review_output: Path | None) -> None:
    unfixed = set()
    fixed = set()
    blockers = []
    advisory_pattern = r"GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}"
    for name, advisory, fixes, aliases in findings:
        ids = [advisory, *aliases]
        if fixes:
            blockers.append(f"{name} {advisory} tersedia perbaikan {', '.join(fixes)}")
            fixed.update(value for value in ids if re.fullmatch(advisory_pattern, value))
        else:
            print(f"Belum ada perbaikan (nonblokir) {name} {advisory}")
            unfixed.update(value for value in ids if re.fullmatch(advisory_pattern, value))
    unfixed -= fixed
    for path, entry in json.loads(read(Path("package-lock.json")))["packages"].items():
        if entry.get("deprecated"):
            blockers.append(f"{path}@{entry['version']} deprecated")
    if blockers:
        raise SystemExit("Audit gagal:\n" + "\n".join(blockers))
    if review_output:
        with review_output.open("a", encoding="utf-8") as output:
            print("unfixed=" + ",".join(sorted(unfixed)), file=output)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audit", action="store_true")
    parser.add_argument("--review-output", type=Path)
    args = parser.parse_args()
    paths = asyncio.run(capture_git_files())
    files = [Path(path) for path in paths.split("\0") if path]
    verify_npm(files)
    verify_python(files)
    print("Integritas dan deklarasi dependensi npm dan Python valid", flush=True)
    if args.audit:
        asyncio.run(audit(args.review_output))


if __name__ == "__main__":
    main()
