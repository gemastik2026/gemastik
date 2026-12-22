import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";

test("Seleksi keamanan mengikuti perubahan Git", () => {
  const cwd = mkdtempSync(join(tmpdir(), "security-ci-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const output = join(cwd, "plan");
  try {
    git("init");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "base");
    for (const [name, expected] of [
      ["README.md", ["secrets"]],
      ["app.ts", ["secrets", "javascript-typescript", "semgrep"]],
      ["app.py", ["secrets", "python", "semgrep"]],
      [
        "requirements.lock",
        [
          "secrets",
          "javascript-typescript",
          "python",
          "actions",
          "semgrep",
          "zizmor",
          "config",
          "fs",
          "review",
          "audit",
        ],
      ],
    ]) {
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(cwd, name), "test");
      git("add", name);
      git("commit", "-m", name);
      writeFileSync(output, "");
      execFileSync(process.execPath, [resolve("scripts/ci/security-plan.mjs")], {
        cwd,
        env: { ...process.env, BASE_SHA: base, GITHUB_OUTPUT: output },
      });
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8").slice(6)), expected);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("PR hanya lolos jika pemeriksaan keamanan sukses", () => {
  for (const result of ["success", "skipped", "failure", "cancelled", undefined]) {
    const run = spawnSync(
      process.execPath,
      ["scripts/ci/verify-required-jobs.mjs", "--require-security"],
      {
        env: {
          ...process.env,
          CI_SELECTION: JSON.stringify({ jobs: { pr: [] } }),
          NEEDS_JSON: JSON.stringify({
            changes: { result: "success" },
            security: result ? { result } : undefined,
          }),
        },
      },
    );
    assert.equal(run.status, result === "success" ? 0 : 1);
  }
});
