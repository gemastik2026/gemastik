import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
    ["scripts/fixtures/knowledge/benchmark-knowledge-pilot.json", "{}"],
    ["systems/ai-plane/tests/fixtures/lightrag-golden-evaluation.jsonl", "{}"],
    ["scripts/fixtures/knowledge/pilot-fixtures.json", "{}"],
    ["systems/ai-plane/models.lock.json", "{}"],
  ]) {
    git("-c", "advice.detachedHead=false", "checkout", "-q", "--detach", base);
    write(file, content);
    check(base, commit(), 1);
  }
  console.log("Trusted policy accepted clean candidate and rejected twenty weakening attempts");
  git("-c", "advice.detachedHead=false", "checkout", "-q", "--detach", base);
  write(".gitignore", "node_modules/\n");
  write("package.json", '{"workspaces":["app"]}');
  write(
    "app/package.json",
    '{"name":"quality-fixture","scripts":{"lint":"eslint . --max-warnings 0"}}',
  );
  const config =
    'export default [{files:["**/*.{js,ts,tsx,mjs}"],linterOptions:{noInlineConfig:true},rules:{"no-undef":"error"}}]';
  write("app/eslint.config.mjs", config);
  write("app/tsconfig.json", '{"compilerOptions":{"strict":true},"include":["src"]}');
  write("app/src/main.ts", "export const value = 1;");
  symlinkSync(join(import.meta.dirname, "../node_modules"), join(cwd, "node_modules"), "junction");
  const effectiveBase = commit();
  function checkEffective(candidate, expected) {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "verify-quality-policy.mjs"), effectiveBase, candidate],
      { cwd, encoding: "utf8" },
    );
    assert.equal(run.status, expected, run.stderr);
  }
  checkEffective(effectiveBase, 0);
  write("app/eslint.config.mjs", config.replace('"error"', '"warn"'));
  checkEffective(commit(), 1);
  write("app/eslint.config.mjs", config);
  write("app/tsconfig.json", '{"compilerOptions":{"strict":false},"include":["src"]}');
  checkEffective(commit(), 1);
  console.log("Effective policy rejected approved candidates with weaker lint and typing");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
