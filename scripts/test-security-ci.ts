import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";

void test("Seleksi keamanan mengikuti perubahan Git", () => {
  const cwd = mkdtempSync(join(tmpdir(), "security-ci-"));
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const output = join(cwd, "plan");
  try {
    git("init");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "base");
    const cases: Array<[string, string[]]> = [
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
          "audit",
        ],
      ],
    ];
    for (const [name, expected] of cases) {
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(cwd, name), "test");
      git("add", name);
      git("commit", "-m", name);
      writeFileSync(output, "");
      execFileSync(process.execPath, [resolve("scripts/ci/security-plan.ts")], {
        cwd,
        env: { ...process.env, BASE_SHA: base, GITHUB_OUTPUT: output },
      });
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8").slice(6)), expected);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

void test("PR hanya lolos jika pemeriksaan keamanan sukses", () => {
  for (const result of ["success", "skipped", "failure", "cancelled", undefined]) {
    const run = spawnSync(
      process.execPath,
      ["scripts/ci/verify-required-jobs.ts", "--require-security"],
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

void test("Review PR memakai hasil audit dari langkah sebelumnya", () => {
  const workflow = readFileSync(".github/workflows/security.yml", "utf8");
  const audit = workflow.indexOf('--review-output "$GITHUB_OUTPUT"');
  assert.ok(audit >= 0 && workflow.indexOf("uses: actions/dependency-review-action@") > audit);
  assert.ok(workflow.includes("allow-ghsas: ${{ steps.audit.outputs.unfixed }}"));
  assert.ok(workflow.includes('--scope fs --report "$RUNNER_TEMP/trivy-fs.json"'));
});

void test("Pemeriksaan image penuh dipindahkan ke job privat server", () => {
  const workflow = readFileSync(".github/workflows/full-validation.yml", "utf8");
  const build = readFileSync("scripts/ci/build-image.ts", "utf8");
  const policy = readFileSync("scripts/ci/trivy-policy.ts", "utf8");
  assert.ok(!workflow.includes("build-image.ts"));
  assert.ok(!workflow.includes("inspect-image.ts"));
  assert.ok(!workflow.includes("--postgres-image"));
  assert.ok(workflow.includes("--check build-definition"));
  assert.ok(build.includes("resolveBaseImageReference"));
  assert.ok(policy.includes("baseImageFromTarget"));
  assert.ok(policy.includes("baseInherited"));
});

void test("Full validation dipanggil workflow_call dari main dengan input snake_case", () => {
  const workflow = readFileSync(".github/workflows/full-validation.yml", "utf8");
  assert.ok(workflow.includes("  workflow_call:\n"));
  assert.ok(
    !/^  (?:workflow_dispatch|push|schedule|pull_request|pull_request_target):/m.test(workflow),
  );
  for (const input of [
    "candidate_sha",
    "expected_main_sha",
    "correlation_id",
    "mode",
    "promotion_enabled",
  ]) {
    assert.ok(workflow.includes(`      ${input}:\n`), input);
  }
  assert.ok(workflow.includes("candidate_sha: ${{ inputs.candidate_sha }}"));
  assert.ok(workflow.includes("expected_main_sha"));
  assert.ok(workflow.includes("correlation_id"));
  assert.ok(workflow.includes('test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"'));
  const checkouts = workflow.match(/uses: actions\/checkout@/g) ?? [];
  const candidateChecks = workflow.match(/Validasi checkout kandidat/g) ?? [];
  const trustedChecks = workflow.match(/Validasi checkout trusted M/g) ?? [];
  assert.equal(checkouts.length, candidateChecks.length + trustedChecks.length);
  assert.ok(trustedChecks.length >= 2);
  assert.ok(workflow.includes("ref: ${{ github.sha }}"));
  assert.ok(workflow.includes("node scripts/ci/strict.ts node scripts/ci/run-ai-plane.ts"));
  assert.ok(workflow.includes("npm run audit:dependencies"));
  assert.ok(
    workflow.includes(
      "node scripts/ci/verify-required-jobs.ts --mode main --require-security --expected-jobs",
    ),
  );
  assert.ok(workflow.includes("required-validation-jobs.json"));
  const releaseStart = workflow.indexOf("  release-validation:");
  assert.ok(releaseStart > 0);
  const release = workflow.slice(releaseStart);
  assert.ok(release.includes("ref: ${{ github.sha }}"));
  assert.ok(!release.includes("ref: ${{ env.CANDIDATE_REVISION }}"));
  const security = readFileSync(".github/workflows/security.yml", "utf8");
  assert.ok(security.includes("      candidate_sha:\n"));
  assert.ok(security.includes("      base_sha:\n"));
  assert.ok(workflow.includes("  CANDIDATE_REVISION: ${{ inputs.candidate_sha }}"));
  assert.ok(workflow.includes("          ref: ${{ env.CANDIDATE_REVISION }}"));
  assert.ok(security.includes("  CANDIDATE_REVISION: ${{ inputs.candidate_sha }}"));
  assert.ok(security.includes("          ref: ${{ env.CANDIDATE_REVISION }}"));
  const securityCheckouts = security.match(/uses: actions\/checkout@/g) ?? [];
  const securityChecks = security.match(/Validasi checkout kandidat/g) ?? [];
  assert.equal(securityCheckouts.length, securityChecks.length);
});

void test("Workflow root nightly memanggil full validation, ephemeral, dan promote satu repo", () => {
  const nightly = readFileSync(".github/workflows/nightly.yml", "utf8");
  const ephemeral = readFileSync(".github/workflows/ephemeral-staging.yml", "utf8");
  const promote = readFileSync(".github/workflows/promote.yml", "utf8");
  assert.ok(nightly.includes("uses: ./.github/workflows/full-validation.yml"));
  assert.ok(nightly.includes("uses: ./.github/workflows/ephemeral-staging.yml"));
  assert.ok(nightly.includes("uses: ./.github/workflows/promote.yml"));
  assert.ok(nightly.includes('cron: "17 18 * * *"'));
  assert.ok(
    !/dispatch-public|dispatch_public|await_public|public_workflow_run_id|private_run_id/.test(
      nightly,
    ),
  );
  for (const content of [ephemeral, promote]) {
    assert.ok(content.includes("  workflow_call:\n"));
    assert.ok(
      !/^  (?:schedule|workflow_dispatch|push|pull_request|pull_request_target):/m.test(content),
    );
    assert.ok(!content.includes("secrets: inherit"));
    assert.ok(content.includes("ref: ${{ github.sha }}"));
    assert.ok(content.includes("Validasi checkout trusted M"));
  }
  assert.ok(ephemeral.includes("environment: staging-supervisor"));
  assert.ok(promote.includes("environment: nightly-status"));
  assert.ok(promote.includes("environment: promotion"));
  assert.ok(promote.includes("publish-failure-status:"));
  assert.ok(promote.includes("--expected-status-id"));
  assert.ok(promote.includes("--expected-publisher-user-id"));
  assert.ok(promote.includes("--run-identity"));
  assert.ok(promote.includes('--hook-dir "$GITHUB_WORKSPACE/infra/ephemeral-staging/hooks"'));
  assert.ok(promote.includes("--finalizer-evidence"));
  assert.ok(promote.includes("--run-evidence"));
  assert.ok(
    !/public_workflow_run_id|public_run_attempt|private_run_id|private_run_attempt/.test(promote),
  );
  assert.ok(!/gemastik-infra/.test(nightly + ephemeral + promote));
});
