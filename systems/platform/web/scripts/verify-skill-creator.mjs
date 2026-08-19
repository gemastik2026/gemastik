#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(WEB, "..", "..", "..");
const SELF = path.resolve(import.meta.dirname, "verify-skill-creator.mjs");
const legacyDeploymentPattern = [
  ["creator", "sandbox"].join("-"),
  ["CREATOR", "_SANDBOX"].join(""),
  ["\\b", String(9630 + 1), "\\b"].join(""),
  ["read", "working", "files"].join("_"),
  ["apply", "working", "file", "operations"].join("_"),
  ["run", "closed", "sandbox", "check"].join("_"),
].join("|");

function fail(label, cmd, args, status) {
  const statusPart = status == null ? "" : ` exited with status ${status}`;
  console.error(`\nFAIL [${label}]: ${cmd} ${args.join(" ")}${statusPart}`);
  process.exit(1);
}

function run(label, cmd, args, opts = {}) {
  console.log(`\n[${label}] $ ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, ...(opts.env ?? {}) },
    cwd: opts.cwd ?? WEB,
  });
  if (result.status !== 0) fail(label, cmd, args, result.status);
  return result;
}

function grepFiles(dirs, pattern) {
  const result = spawnSync("rg", ["-l", pattern, ...dirs], {
    encoding: "utf8",
    cwd: WEB,
  });
  if (result.status === 0) {
    return result.stdout.trim().split("\n").filter(Boolean)
      .filter((file) => path.resolve(WEB, file) !== SELF);
  }
  if (result.status === 1) return [];
  fail("forbidden-reference scan", "rg", ["-l", pattern, ...dirs], result.status);
}

function assertFileContains(relativeFile, required, forbidden = []) {
  const file = path.resolve(ROOT, relativeFile);
  const source = fs.readFileSync(file, "utf8");
  for (const text of required) {
    if (!source.includes(text)) {
      fail("deterministic operations evidence", "assert", [relativeFile, text], 1);
    }
  }
  for (const text of forbidden) {
    if (source.includes(text)) {
      fail("deterministic operations cleanup", "assert", [relativeFile, `forbidden ${text}`], 1);
    }
  }
}

// 1. Focused Creator unit / component / acceptance tests
const creatorUnitTests = [
  "tests/unit/skill-creator-auth.test.ts",
  "tests/unit/skill-creator-contracts.test.ts",
  "tests/unit/skill-creator-evaluation.test.ts",
  "tests/unit/skill-creator-knowledge.test.ts",
  "tests/unit/skill-creator-mcp.test.ts",
  "tests/unit/skill-creator-migration.test.ts",
  "tests/unit/skill-creator-ndjson.test.ts",
  "tests/unit/skill-creator-prompt.test.ts",
  "tests/unit/skill-creator-agent-factory.test.ts",
  "tests/unit/skill-creator-production.test.ts",
  "tests/unit/skill-creator-route.test.ts",
  "tests/unit/skill-creator-runner.test.ts",
  "tests/unit/skill-creator-sdk-bootstrap.test.ts",
  "tests/unit/skill-creator-session-route.test.ts",
  "tests/unit/skill-creator-session.test.ts",
  "tests/unit/skill-creator-shell-executor.test.ts",
  "tests/unit/skill-creator-toolkit.test.ts",
  "tests/unit/skill-creator-tools.test.ts",
  "tests/unit/skill-creator-workflow.test.ts",
  "tests/unit/skill-creator-workspace-manager.test.ts",
  "tests/unit/skill-creator-workspace-policy.test.ts",
  "tests/unit/remove-persistent-skill-evaluations.test.ts",
  "tests/unit/env.test.ts",
  "tests/unit/mcp-gateway.test.ts",
  "tests/unit/skill-repository-stored-file.test.ts",
  "tests/unit/skill-editor-state.test.ts",
  "tests/unit/skill-openai-package-contract.test.ts",
  "tests/unit/skill-package-validator.test.ts",
  "tests/unit/skill-exporter.test.ts",
  "tests/unit/skill-import.test.ts",
];
const creatorComponentTests = [
  "tests/components/skill-creator-accessibility.test.tsx",
  "tests/components/skill-creator-activity-stream.test.tsx",
  "tests/components/skill-creator-pages.test.tsx",
  "tests/components/skill-creator-reducer.test.ts",
  "tests/components/skill-creator-stream-client.test.ts",
  "tests/components/skill-creator-workspace.test.tsx",
];
run("creator unit+component tests", "npx", [
  "vitest", "run", "--config", "vitest.config.ts",
  ...creatorUnitTests,
  ...creatorComponentTests,
]);
run("creator acceptance test", "npx", [
  "vitest", "run", "--config", "vitest.acceptance.config.ts",
  "tests/acceptance/skill-creator-architecture",
]);
run("creator shell isolation test", "npx", [
  "vitest", "run", "--config", "vitest.config.ts",
  "tests/integration/skill-creator-shell-isolation.test.ts",
]);

// 2. Typecheck
run("typecheck", "npm", ["run", "typecheck"]);

// 3. Lint
run("lint", "npm", ["run", "lint"]);

// 4. Static forbidden-reference scan
const browserHits = grepFiles(["components/skill-creator"],
  "localStorage|sessionStorage|indexedDB|new Worker|ServiceWorker|maxIteration|iterationLimit|MAX_ITERATION|maxTurns|workflowTimeout|operationTimeout|interview");
if (browserHits.length > 0) {
  fail("forbidden-reference scan (browser vocabulary)", "rg", ["-l", "browser ephemeral terms", "components/skill-creator"]);
}
console.log("\n[forbidden-reference scan] no browser persistence/worker/stage vocabulary");

const legacyHits = grepFiles(["lib", "app", "components", "scripts", "worker"],
  "skill-evaluations|skill-evaluator|skill_evaluation_sessions|lib/skill-evaluations|skill-studio/evaluation|ai-panel|AiPanel|promoteEvaluationCandidate|commitEvaluationCandidate|SkillGenerator");
if (legacyHits.length > 0) {
  console.error(`\nFAIL [forbidden-reference scan]: legacy Skill evaluation references remain in:\n  ${legacyHits.join("\n  ")}`);
  process.exit(1);
}
console.log("[forbidden-reference scan] no legacy Skill evaluation references remain");

const deploymentHits = grepRepository(
  legacyDeploymentPattern,
  [
    "systems/platform", "systems/ai-plane", "compose.yml", "compose.dev.yml",
    ".env.example", "docs/operations", "scripts", "README.md",
  ],
);
if (deploymentHits.length > 0) {
  console.error(`\nFAIL [forbidden-reference scan]: legacy Creator deployment references remain in:\n  ${deploymentHits.join("\n  ")}`);
  process.exit(1);
}
console.log("[forbidden-reference scan] no legacy Creator deployment or capability references remain");

// 5. Deterministic local operations evidence. These assertions do not require
// Supabase, Ollama, Docker, or a confirmed external E2E target.
assertFileContains("docs/operations/skill-creator.md", [
  "one-replica and process-local",
  "setiap lima menit",
  "30 menit",
  "Bubblewrap",
  "default exec_shell revision",
  "20260803090000_skill_creator_exec_shell_workflow.sql",
  "20260816120000_skill_creator_evaluation_loop.sql",
  "unbounded quality loop",
  "RUN_PLATFORM_LIVE_E2E=true",
  "SKILL_CREATOR_ENABLED=false",
  "tidak dapat memulihkan workspace ephemeral yang hilang",
]);
assertFileContains("docs/operations/monorepo-compose.md", ["platform-web", "Bubblewrap", "30 menit", "lima menit", "SKILL_CREATOR_ENABLED=false"]);
assertFileContains("systems/platform/README.md", ["platform-web", "Bubblewrap", "30 menit", "lima menit", "SKILL_CREATOR_ENABLED=false"]);
assertFileContains("systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts", ["/api/skill-creator/sessions", "sessionId", "expectedWorkspaceVersion"]);
assertFileContains("systems/platform/web/tests/e2e/skill-creator-recovery.spec.ts", ["CREATOR_SESSION_GONE", "expectedWorkspaceVersion"]);
assertFileContains("systems/platform/web/supabase/migrations/20260803090000_skill_creator_exec_shell_workflow.sql", ["exec_shell"]);
assertFileContains("systems/platform/web/supabase/migrations/20260816120000_skill_creator_evaluation_loop.sql", [
  "define_test_cases", "run_behavioral_evaluation", "unbounded quality loop", "report_ready only",
]);
assertFileContains("systems/platform/web/playwright.live.config.ts", ["ai-plane-tunnel"], ["creator-model-server.ts"]);
assertFileContains("systems/platform/web/tests/e2e/skill-creator-ppid-live.spec.ts", [
  "RUN_PLATFORM_LIVE_E2E", "createPpidInstitutionAdmin", "automatic_continuation", "Skill siap ditinjau",
]);
assertFileContains("systems/platform/web/Dockerfile", ["skills-reference/openai-skill-creator", "/opt/skill-creator-toolkit"]);
assertFileContains("systems/platform/web/lib/skill-creator/agent-factory.ts", ["@openai/agents", "SKILL_CREATOR_TOOLKIT_MOUNT"]);
assertFileContains("systems/platform/web/lib/skill-creator/toolkit.ts", ["/opt/skill-creator-toolkit", "CREATOR_TOOLKIT_UNAVAILABLE"]);
assertFileContains("skills-reference/openai-skill-creator/SKILL.md", ["Skill Creation Process", "quick_validate.py"]);
console.log("[deterministic operations evidence] docs, forced workflow, and session journeys are present");

// 6. Optional integration tests (confirmed Supabase target)
if (process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true") {
  run("creator integration tests", "npm", ["run", "test:integration", "--",
    "tests/integration/skill-creator-lifecycle.test.ts",
    "tests/integration/skill-creator-resource-scope.test.ts"]);
} else {
  console.log("\n[integration tests] SKIPPED (SUPABASE_TEST_TARGET_CONFIRMED is not 'true')");
}

// 7. Optional Playwright tests (confirmed E2E environment)
if (process.env.RUN_PLATFORM_E2E === "true") {
  run("creator e2e tests", "npm", ["run", "test:e2e", "--",
    "tests/e2e/skill-creator-workspace.spec.ts",
    "tests/e2e/skill-creator-recovery.spec.ts"]);
} else {
  console.log("\n[creator e2e tests] SKIPPED (RUN_PLATFORM_E2E is not 'true')");
}

if (process.env.RUN_PLATFORM_LIVE_E2E === "true") {
  run("creator live PPID e2e", "npx", [
    "playwright", "test", "--config", "playwright.live.config.ts",
    "tests/e2e/skill-creator-ppid-live.spec.ts", "--project=desktop-chromium",
  ]);
} else {
  console.log("\n[creator live PPID e2e] SKIPPED (RUN_PLATFORM_LIVE_E2E is not 'true')");
}

console.log("\nverify:skill-creator passed.");

function grepRepository(pattern, dirs) {
  const args = [
    "-l", "--glob", "!node_modules/**", "--glob", "!.next/**", "--glob", "!test-results/**",
    "--glob", "!.worktrees/**",
    "--glob", "!systems/platform/web/supabase/migrations/20260801090000_skill_creator_system_workflow.sql",
    "--glob", "!docs/superpowers/plans/**", "--glob", "!docs/superpowers/specs/**",
    pattern, ...dirs,
  ];
  const result = spawnSync("rg", args, { encoding: "utf8", cwd: ROOT });
  if (result.status === 0) return result.stdout.trim().split("\n").filter(Boolean);
  if (result.status === 1) return [];
  fail("repository forbidden-reference scan", "rg", args, result.status);
}
