#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(WEB, "..", "..", "..");
const AI_PLANE = path.join(ROOT, "systems", "ai-plane");
const SELF = path.resolve(import.meta.dirname, "verify-skill-creator.mjs");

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

// 1. Focused Creator unit / component / acceptance tests
const creatorUnitTests = [
  "tests/unit/skill-creator-auth.test.ts",
  "tests/unit/skill-creator-contracts.test.ts",
  "tests/unit/skill-creator-evaluation.test.ts",
  "tests/unit/skill-creator-file-operations.test.ts",
  "tests/unit/skill-creator-knowledge.test.ts",
  "tests/unit/skill-creator-mcp.test.ts",
  "tests/unit/skill-creator-migration.test.ts",
  "tests/unit/skill-creator-model.test.ts",
  "tests/unit/skill-creator-ndjson.test.ts",
  "tests/unit/skill-creator-orchestrator.test.ts",
  "tests/unit/skill-creator-prompt.test.ts",
  "tests/unit/skill-creator-route.test.ts",
  "tests/unit/skill-creator-sandbox-client.test.ts",
  "tests/unit/skill-creator-tools.test.ts",
  "tests/unit/skill-creator-workflow.test.ts",
  "tests/unit/remove-persistent-skill-evaluations.test.ts",
  "tests/unit/env.test.ts",
  "tests/unit/mcp-gateway.test.ts",
  "tests/unit/skill-repository-stored-file.test.ts",
  "tests/unit/skill-editor-state.test.ts",
];
const creatorComponentTests = [
  "tests/components/skill-creator-accessibility.test.tsx",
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

// 2. Typecheck
run("typecheck", "npm", ["run", "typecheck"]);

// 3. Lint
run("lint", "npm", ["run", "lint"]);

// 4. Python Creator sandbox unit / contract / security tests
const creatorSandboxTests = [
  "tests/unit/test_creator_sandbox_contract.py",
  "tests/unit/test_creator_sandbox_runner.py",
  "tests/contract/test_creator_sandbox_api.py",
  "tests/security/test_creator_sandbox_security.py",
];
run("creator sandbox pytest", "python3", ["-m", "pytest", "-q", ...creatorSandboxTests], { cwd: AI_PLANE });

// 5. Static forbidden-reference scan
const browserHits = grepFiles(["components/skill-creator"],
  "localStorage|sessionStorage|indexedDB|new Worker|ServiceWorker|/sessions|maxIteration|iterationLimit|MAX_ITERATION|maxTurns|workflowTimeout|operationTimeout|interview");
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

console.log("\nverify:skill-creator passed.");
