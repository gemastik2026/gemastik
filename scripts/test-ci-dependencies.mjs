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

function write(name, value) {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
function read(name) {
  return readFileSync(join(cwd, name), "utf8");
}
function replace(name, from, to) {
  const text = read(name);
  assert.ok(text.includes(from), name + " missing " + from);
  write(name, text.replace(from, to));
}
function git(...args) {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}
function verify() {
  return spawnSync(python, ["-I", verifier], { cwd, encoding: "utf8" });
}
function reset() {
  git("checkout", "-q", "--", ".");
  git("clean", "-fdq");
}
function dropHashes(file, name) {
  const lines = read(file).split("\n");
  const start = lines.findIndex((line) => line.startsWith(name + "=="));
  assert.ok(start >= 0, name);
  let end = start + 1;
  while (lines[end]?.startsWith("    --hash=")) end++;
  lines.splice(start, end - start, lines[start].replace(/\s*\\\s*$/, ""));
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
const keep = (name) => {
  const base = name.split("/").pop();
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
    name === "scripts/ci/python-quality.mjs"
  );
};
for (const name of files.filter(keep)) {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  copyFileSync(join(root, name), join(cwd, name));
}
git("add", ".");
after(() => rmSync(cwd, { recursive: true, force: true }));

test("baseline real repository verifies", () => {
  reset();
  const run = verify();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /valid/);
});

const failures = [
  [
    "tampered Python lock",
    () => replace("systems/ai-plane/requirements.lock", "fastapi==0.168.4", "fastapi==0.168.5"),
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
    () => dropHashes("systems/ai-plane/requirements.lock", "fastapi"),
    "hash SHA-256 tidak valid",
  ],
  [
    "undeclared import",
    () => appendFileSync(join(cwd, "systems/ai-plane/app/config.py"), "\nimport requests\n"),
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
    () => write("loose.py", "import sys\n"),
    "Berkas Python tanpa pemilik dependensi",
  ],
  [
    "orphan Python manifest",
    () => write("requirements-extra.txt", "requests==2.32.3\n"),
    "Inventaris dependensi Python berubah",
  ],
  [
    "tampered npm lock",
    () => replace("package-lock.json", '"lockfileVersion": 3', '"lockfileVersion": 2'),
    "package-lock.json v3 wajib tersedia",
  ],
  ["orphan npm manifest", () => write("yarn.lock", ""), "Inventaris npm berubah"],
];

for (const [name, mutate, error] of failures) {
  test(name, () => {
    reset();
    mutate();
    const run = verify();
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.ok(run.stderr.includes(error), error + "\n" + run.stderr);
  });
}

test("Pengecualian Pillow berhenti ketika rilis atau advisory berubah", () => {
  const script = `
import runpy, sys
policy = runpy.run_path(sys.argv[1])
allowed = policy["pillow_exception_allowed"]
info = {"name": "pillow", "version": "13.0.0"}
report = {"id": "GHSA-rr9w-vmjp-9cg9", "aliases": ["CVE-2026-137940"], "fixed_in": []}
def check(package, advisory):
    return allowed({"info": package, "vulnerabilities": [advisory]})
assert check(info, report)
assert not check(dict(info, version="13.0.1"), report)
assert not check(dict(info, name="other"), report)
assert not check(info, dict(report, fixed_in=["13.1.0"]))
assert not check(info, dict(report, id="other"))
assert not check(info, dict(report, aliases=[]))
assert not allowed({})
assert not allowed({"info": info, "vulnerabilities": []})
`;
  execFileSync(python, ["-I", "-c", script, verifier], { cwd });
});

test("Filter metadata MinerU mempertahankan peringatan lain", () => {
  const generator = read("scripts/regenerate-ai-locks.py");
  const filter = generator.match(/PYTHONWARNINGS=([^"]+)/)?.[1];
  assert.ok(filter);
  const script = `
from warnings import warn_explicit
for module, message in [("setuptools.dist", "License classifiers are deprecated."), ("setuptools.dist", "Other warning"), ("other", "License classifiers are deprecated.")]:
    warn_explicit(message, UserWarning, "dist.py", 765, module=module)
`;
  const run = spawnSync(python, ["-I", "-W", filter, "-c", script], { cwd, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Other warning/);
  assert.equal(run.stderr.match(/License classifiers/g)?.length, 1);
});
