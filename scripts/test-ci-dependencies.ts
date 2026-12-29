import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "..");
const cwd = mkdtempSync(join(tmpdir(), "ci-dependencies-"));
const python = process.platform === "win32" ? "python" : "python3";
const verifier = join(root, "scripts/ci/dependencies.py");

function write(name: string, value: string): void {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
function read(name: string): string {
  return readFileSync(join(cwd, name), "utf8");
}
function replace(name: string, from: string, to: string): void {
  const text = read(name);
  assert.ok(text.includes(from), name + " missing " + from);
  write(name, text.replace(from, to));
}
function git(...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}
function verify() {
  return spawnSync(python, ["-I", verifier], { cwd, encoding: "utf8" });
}
function reset(): void {
  git("checkout", "-q", "--", ".");
  git("clean", "-fdq");
}
function dropHashes(file: string, name: string): void {
  const lines = read(file).split("\n");
  const start = lines.findIndex((line) => line.startsWith(name + "=="));
  assert.ok(start >= 0, name);
  let end = start + 1;
  while (lines[end]?.startsWith("    --hash=")) end++;
  const first = lines[start];
  assert.ok(first);
  lines.splice(start, end - start, first.replace(/\s*\\\s*$/, ""));
  write(file, lines.join("\n"));
}

git("init", "-q");
git("config", "core.autocrlf", "false");
git("config", "core.eol", "lf");
const files = execFileSync("git", ["ls-files", "-coz", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const keep = (name: string): boolean => {
  const base = name.split("/").pop() ?? "";
  return (
    /\.(py|pyi|pyw)$/.test(base) ||
    [
      "package.json",
      "package-lock.json",
      "pyproject.toml",
      "compose.yml",
      "adapter.Dockerfile",
    ].includes(base) ||
    /^requirements.*\.(in|lock|txt)$/.test(base) ||
    /^(Pipfile(?:\.lock)?|(?:uv|poetry|pdm)\.lock)$/.test(base) ||
    name === "scripts/ci/python-quality.ts"
  );
};
for (const name of files.filter(keep)) {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  copyFileSync(join(root, name), join(cwd, name));
}
git("add", ".");
after(() => {
  rmSync(cwd, { recursive: true, force: true });
});

void test("baseline real repository verifies", () => {
  reset();
  const run = verify();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /valid/);
});

const failures: Array<[string, () => void, string]> = [
  [
    "tampered Python lock",
    () => {
      replace("systems/ai-plane/requirements.lock", "fastapi==0.168.4", "fastapi==0.168.5");
    },
    "lock tidak sesuai ['fastapi']",
  ],
  [
    "conflicting pins in the CI environment",
    () => {
      const lock = "systems/ai-plane/release/requirements.lock";
      const pin = read(lock).match(/^anyio==[^ ]+/m)?.[0];
      assert.ok(pin);
      replace(lock, pin, "anyio==0.0.0");
    },
    "Versi paket lintas lock CI berbeda: anyio",
  ],
  [
    "missing lock hash",
    () => {
      dropHashes("systems/ai-plane/requirements.lock", "fastapi");
    },
    "hash SHA-256 tidak valid",
  ],
  [
    "undeclared import",
    () => {
      appendFileSync(join(cwd, "systems/ai-plane/app/config.py"), "\nimport requests\n");
    },
    "tidak dideklarasikan ['requests']",
  ],
  [
    "unused dependency",
    () => {
      replace(
        "systems/ai-plane/pyproject.toml",
        '  "uvicorn==0.58.0",\n]',
        '  "uvicorn==0.58.0",\n  "unused-demo==1.0.0",\n]',
      );
      appendFileSync(
        join(cwd, "systems/ai-plane/requirements.lock"),
        "unused-demo==1.0.0 \\\n    --hash=sha256:" + "0".repeat(64) + "\n",
      );
    },
    "tidak digunakan ['unused-demo']",
  ],
  [
    "unowned Python source",
    () => {
      write("loose.py", "import sys\n");
    },
    "Berkas Python tanpa pemilik dependensi",
  ],
  [
    "infra Python third-party import",
    () => {
      appendFileSync(
        join(cwd, "infra/ephemeral-staging/relays/result-relay.py"),
        "\nimport requests\n",
      );
    },
    "wajib hanya stdlib: ['requests']",
  ],
  [
    "orphan Python manifest",
    () => {
      write("requirements-extra.txt", "requests==2.32.3\n");
    },
    "Inventaris dependensi Python berubah",
  ],
  [
    "tampered npm lock",
    () => {
      replace("package-lock.json", '"lockfileVersion": 3', '"lockfileVersion": 2');
    },
    "package-lock.json v3 wajib tersedia",
  ],
  [
    "orphan npm manifest",
    () => {
      write("yarn.lock", "");
    },
    "Inventaris npm berubah",
  ],
];

for (const [name, mutate, error] of failures) {
  void test(name, () => {
    reset();
    mutate();
    const run = verify();
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.ok(run.stderr.includes(error), error + "\n" + run.stderr);
  });
}

void test("Audit menolak perbaikan tersedia, metadata rusak, dan deprecation secara terpisah", () => {
  reset();
  const script = `
import asyncio, json, runpy, sys
from pathlib import Path
from unittest.mock import AsyncMock, patch
policy = runpy.run_path(sys.argv[1])
enforce = policy["enforce_audit"]
output = Path("outputs")
lock = Path("package-lock.json")
lock.write_text(json.dumps(dict(packages=dict())))
ghsa = "GHSA-abcd-abcd-abcd"
issue = dict(id="CVE-2026-1234", aliases=[ghsa], fix_versions=[])
package = dict(name="example", version="1", vulns=[issue])
report = dict(dependencies=[package])
def ensure_blocked(findings, message):
    try:
        enforce(findings, None)
    except SystemExit as error:
        assert message in str(error), error
    else:
        raise AssertionError("Audit seharusnya gagal")
unfixed = policy["pip_findings"](report)
enforce(unfixed + unfixed, output)
assert output.read_text().splitlines() == ["unfixed=" + ghsa]
issue["fix_versions"] = ["2"]
ensure_blocked(unfixed + policy["pip_findings"](report), "tersedia perbaikan")
issue["fix_versions"] = None
try:
    policy["pip_findings"](report)
except ValueError:
    pass
else:
    raise AssertionError("Versi rusak tidak ditolak")
npm = policy["npm_findings"]
item = dict(via=[dict(url="https://github.com/advisories/" + ghsa)], fixAvailable=False)
npm_report = dict(auditReportVersion=2, vulnerabilities=dict(example=item))
with patch.dict(npm.__globals__, npm_fixes=AsyncMock(return_value=[])):
    enforce(asyncio.run(npm(npm_report)), None)
with patch.dict(npm.__globals__, npm_fixes=AsyncMock(return_value=["3"])):
    ensure_blocked(asyncio.run(npm(npm_report)), "tersedia perbaikan")
item["fixAvailable"] = dict(version="4")
ensure_blocked(asyncio.run(npm(npm_report)), "tersedia perbaikan")
lock.write_text(json.dumps(dict(packages=dict(example=dict(version="1", deprecated="old")))))
ensure_blocked(unfixed, "deprecated")
`;
  execFileSync(python, ["-I", "-c", script, verifier], { cwd });
});

void test("Generator lock menolak deprecation tanpa pengecualian MinerU", () => {
  const generator = read("scripts/regenerate-ai-locks.py");
  const filter = generator.match(/PYTHONWARNINGS=([^"]+)/)?.[1];
  assert.ok(filter);
  assert.doesNotMatch(filter, /ignore/);
  const script = "import warnings; warnings.warn('old API', DeprecationWarning)";
  const run = spawnSync(python, ["-I", "-W", filter, "-c", script], { cwd, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /DeprecationWarning: old API/);
});
