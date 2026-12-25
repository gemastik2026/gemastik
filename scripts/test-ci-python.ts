import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = join(import.meta.dirname, "..");
const cwd = mkdtempSync(join(tmpdir(), "ci-python-"));
after(() => {
  rmSync(cwd, { recursive: true, force: true });
});
const ty = "ty";
const tyArgs = ["check", "--config-file", "scripts/ci/ty.toml", "--error-on-warning"];
const ruffArgs = ["check", "--config", "systems/ai-plane/ruff.toml", "--ignore-noqa"];

function lint(command: string, args: string[], name: string, source: string) {
  const file = join(cwd, name);
  writeFileSync(file, source);
  const result = spawnSync(command, [...args, file], { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function rejects(
  command: string,
  args: string[],
  name: string,
  source: string,
  diagnostics: string[],
): void {
  const result = lint(command, args, name, source);
  const output = result.stdout + result.stderr;
  assert.notEqual(result.status, 0, output);
  for (const diagnostic of diagnostics) assert.ok(output.includes(diagnostic), output);
}

const clean = `def add(a: int, b: int) -> int:\n    return a + b\n`;

void test("clean code passes ty and ruff", () => {
  const tools: Array<[string, string[]]> = [
    [ty, tyArgs],
    ["ruff", ruffArgs],
  ];
  for (const [command, args] of tools) {
    const result = lint(command, args, "clean.py", clean);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

const tyCases: Array<[string, string, string, string[]]> = [
  [
    "implicit Any assignment",
    "assignment.py",
    'import json\nvalue: int = json.loads("1")\n',
    ["unsound-assignment"],
  ],
  [
    "implicit Any return",
    "returns.py",
    "import json\ndef read(raw: str) -> int:\n    return json.loads(raw)\n",
    ["unsound-return"],
  ],
  [
    "bare generic",
    "generic.py",
    "def size(items: list) -> int:\n    return len(items)\n",
    ["missing-type-argument"],
  ],
  [
    "bad return",
    "bad_return.py",
    `def add(a: int, b: int) -> int:\n    return "bad"\n`,
    ["invalid-explicit-return"],
  ],
  [
    "missing await",
    "missing_await.py",
    `async def work() -> int:\n    return 1\n\nasync def main() -> None:\n    work()\n`,
    ["unused-coroutine"],
  ],
  [
    "optional member",
    "optional_member.py",
    `class Box:\n    value: int\n\ndef read(box: Box | None) -> int:\n    return box.value\n`,
    ["missing-union-attribute"],
  ],
];

for (const [label, name, source, diagnostics] of tyCases) {
  void test(`ty rejects ${label}`, () => {
    rejects(ty, tyArgs, name, source, diagnostics);
  });
}

const ruffCases: Array<[string, string, string, string[]]> = [
  [
    "missing annotations",
    "missing_annotations.py",
    `def add(a, b):\n    return a + b\n`,
    ["ANN001", "ANN201"],
  ],
  ["unused import", "unused_import.py", `import os\n`, ["F401"]],
];

for (const [label, name, source, diagnostics] of ruffCases) {
  void test(`ruff rejects ${label}`, () => {
    rejects("ruff", ruffArgs, name, source, diagnostics);
  });
}

void test("ty reaches scripts, stubs and tracked files hidden by gitignore", () => {
  const repo = join(cwd, "repo");
  mkdirSync(join(repo, "systems/ai-plane"), { recursive: true });
  mkdirSync(join(repo, "scripts/ci"), { recursive: true });
  for (const file of ["scripts/ci/python-quality.ts", "scripts/ci/ty.toml"]) {
    copyFileSync(join(root, file), join(repo, file));
  }
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const names = ["tracked.py", "stub.pyi", "gui.pyw"];
  for (const name of names) writeFileSync(join(repo, "scripts", name), "flag: bool = 42\n");
  execFileSync("git", ["add", "scripts/tracked.py"], { cwd: repo });
  writeFileSync(join(repo, ".gitignore"), "tracked.py\n");
  const result = spawnSync(process.execPath, ["scripts/ci/python-quality.ts", "ty", "check"], {
    cwd: repo,
    encoding: "utf8",
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  for (const name of names) assert.ok(output.includes(name), output);
  assert.equal(output.match(/invalid-assignment/g)?.length, 3, output);
});
