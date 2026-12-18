import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const cwd = mkdtempSync(join(tmpdir(), "quality-policy-"));
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function write(file, content) {
  const path = join(cwd, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
function commit() {
  git("add", ".");
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-qm", "QA");
  return git("rev-parse", "HEAD");
}
function check(base, candidate, expected) {
  const run = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "verify-trusted-quality.mjs"), base, candidate],
    { cwd, encoding: "utf8" },
  );
  assert.equal(run.status, expected, run.stderr);
}
try {
  git("init", "-q");
  write("eslint.config.mjs", 'export default [{rules:{"no-undef":"error"}}]');
  write("package.json", '{"scripts":{"verify":"node scripts/verify-comments.mjs"}}');
  write("tsconfig.json", '{"compilerOptions":{"strict":true}}');
  write(".github/workflows/quality.yml", "name: quality");
  write("scripts/verify-comments.mjs", "process.exit(1)");
  const base = commit();
  write("src/index.js", "export const value = 1");
  check(base, commit(), 0);
  for (const [file, content] of [
    ["eslint.config.mjs", 'export default [{rules:{"no-undef":"off"}}]'],
    [".gitignore", "src/"],
    ["tsconfig.json", '{"compilerOptions":{"strict":false}}'],
    ["package.json", '{"scripts":{"verify":"true"}}'],
    ["scripts/verify-comments.mjs", "process.exit(0)"],
    [".github/workflows/quality.yml", "name: disabled"],
    ["eslint-suppressions.json", "{}"],
    [".github/CODEOWNERS", "* @someone"],
    ["scripts/compose-build.mjs", "process.exit(0)"],
    ["scripts/test-ppid-cross-plane.mjs", "process.exit(0)"],
    ["scripts/test-instansi-cross-plane.mjs", "process.exit(0)"],
    ["scripts/lib/knowledge-evaluation.test.mjs", ""],
    ["systems/ai-plane/requirements.lock", "pytest==0.0.1"],
    ["systems/ai-plane/tests/unit/test_models.py", ""],
    ["systems/platform/api/test/unit/model.test.ts", ""],
    ["systems/platform/web/tests/mocks/server-only.ts", ""],
  ]) {
    git("checkout", "--detach", base);
    write(file, content);
    check(base, commit(), 1);
  }
  console.log("Trusted policy accepted clean candidate and rejected sixteen weakening attempts");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
