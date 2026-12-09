#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(WEB, "..", "..", "..");
const failures = [];

function check(id, ok, detail) {
  if (!ok) failures.push(`${id}: ${detail}`);
  console.log(`${ok ? "PASS" : "FAIL"} ${id}${ok ? "" : ` \u2014 ${detail}`}`);
}

function grepCount(pattern, cwd) {
  try {
    const out = execSync(
      `grep -rEl "${pattern}" lib app components scripts worker 2>/dev/null || true`,
      { cwd, encoding: "utf8" },
    );
    return out
      .trim()
      .split("\n")
      .filter(Boolean)
      .filter((f) => !f.endsWith("verify-agents-sdk-cutover.mjs"));
  } catch {
    return [];
  }
}

// 1. Removed modules are gone
for (const file of [
  "lib/gov-agent/workflow.ts",
  "lib/gov-agent/runtime-ai.ts",
  "lib/gov-agent/runtime-mcp.ts",
  "lib/gov-agent/tools.ts",
  "lib/gov-agent/vault.ts",
  "lib/gov-agent/privacy.ts",
  "scripts/verify-llamaindex-cutover.mjs",
]) {
  check(`removed:${file}`, !existsSync(path.join(WEB, file)), "file still exists");
}
check(
  "removed:runbook",
  !existsSync(path.join(ROOT, "docs/operations/llamaindex-gov-agent.md")),
  "file still exists",
);

// 2. New runtime modules exist
for (const file of [
  "lib/gov-agent/sdk-bootstrap.ts",
  "lib/gov-agent/gatekeeper.ts",
  "lib/gov-agent/agent-instructions.ts",
  "lib/gov-agent/skill-tools.ts",
  "lib/gov-agent/agent-factory.ts",
  "lib/gov-agent/stream-mapper.ts",
  "lib/gov-agent/conversation-session.ts",
  "lib/gov-agent/mutation-dispatch.ts",
  "lib/gov-agent/turn-runner.ts",
  "lib/gov-agent/scripted-model.ts",
]) {
  check(`present:${file}`, existsSync(path.join(WEB, file)), "file missing");
}
check(
  "present:migration",
  existsSync(path.join(WEB, "supabase/migrations/20260729120000_agents_sdk_cutover.sql")),
  "file missing",
);

// 3. Dependencies
const pkg = JSON.parse(readFileSync(path.join(WEB, "package.json"), "utf8"));
const lock = readFileSync(path.join(ROOT, "package-lock.json"), "utf8");
check("deps:agents", Boolean(pkg.dependencies?.["@openai/agents"]), "@openai/agents missing");
check("deps:agents-lock", lock.includes('"@openai/agents"'), "@openai/agents missing from lock");
for (const dep of ["@llamaindex/core", "@llamaindex/workflow", "@llamaindex/workflow-core"]) {
  check(
    `deps:removed:${dep}`,
    !pkg.dependencies?.[dep] && !pkg.devDependencies?.[dep],
    "still in package.json",
  );
}

// 4. No llamaindex / vault / privacy references in runtime source
const llamaindexHits = grepCount("llamaindex|@llamaindex", WEB);
check("grep:llamaindex", llamaindexHits.length === 0, llamaindexHits.join(", "));
const vaultHits = grepCount('gov-agent/vault|from "\\./vault"', WEB);
check("grep:vault", vaultHits.length === 0, "vault references remain");
const privacyHits = grepCount('gov-agent/privacy|from "\\./privacy"', WEB);
check("grep:privacy", privacyHits.length === 0, "privacy references remain");

// 5. Environment
const envSource = readFileSync(path.join(WEB, "lib/env.ts"), "utf8");
check(
  "env:vault-absent",
  !envSource.includes("GOV_AGENT_VAULT_KEY"),
  "GOV_AGENT_VAULT_KEY still in lib/env.ts",
);
for (const key of ["OLLAMA_BASE_URL"]) {
  check(`env:required:${key}`, envSource.includes(key), `${key} missing from lib/env.ts`);
}
const envExample = readFileSync(path.join(ROOT, "systems/platform/.env.example"), "utf8");
check(
  "env:example-vault-absent",
  !envExample.includes("GOV_AGENT_VAULT_KEY"),
  "still in .env.example",
);

// 6. Runbook exists
check(
  "docs:runbook",
  existsSync(path.join(ROOT, "docs/operations/agents-sdk-gov-agent.md")),
  "runbook missing",
);

if (failures.length > 0) {
  console.error(`\n${failures.length} cutover check(s) failed.`);
  process.exit(1);
}
console.log("\nAgents SDK cutover verification passed.");
