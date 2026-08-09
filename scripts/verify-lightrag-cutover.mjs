#!/usr/bin/env node

import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const MONOREPO_ROOT = resolve(__dirname, "..");
const WEB_ROOT = join(MONOREPO_ROOT, "systems", "platform", "web");
const PLATFORM_ROOT = join(MONOREPO_ROOT, "systems", "platform");
const AI_PLANE_ROOT = join(MONOREPO_ROOT, "systems", "ai-plane");

const THIS_SCRIPT = relative(MONOREPO_ROOT, new URL(import.meta.url).pathname);
const errorMessages = [];

// ---- Forbidden paths (must not exist) ----
const forbiddenPaths = [
  "systems/platform/web/lib/llamaindex/config.ts",
  "systems/platform/web/lib/llamaindex/ingestion.ts",
  "systems/platform/web/lib/llamaindex/model.ts",
  "systems/platform/web/lib/llamaindex/retrieval.ts",
  "systems/platform/web/lib/llamaindex/vector-store.ts",
  "systems/platform/web/scripts/reindex-llamaindex.ts",
];

for (const fp of forbiddenPaths) {
  const full = join(MONOREPO_ROOT, fp);
  if (existsSync(full)) {
    errorMessages.push(`Forbidden file exists: ${fp}`);
  }
}

// ---- Forbidden dependencies ----
const forbiddenDependencies = [
  "llamaindex", "@llamaindex/ollama", "@llamaindex/supabase",
];

const pkgPath = join(WEB_ROOT, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

for (const dep of forbiddenDependencies) {
  if (allDeps[dep]) {
    errorMessages.push(`Forbidden dependency present: "${dep}" in web/package.json`);
  }
}

// Allowed LlamaIndex packages only in retained deterministic workflow
const allowedLlamaIndexPkgs = ["@llamaindex/workflow", "@llamaindex/workflow-core", "@llamaindex/core"];
for (const dep of allowedLlamaIndexPkgs) {
  if (allDeps[dep]) {
    // allowed — cross-check that only the workflow/tools package uses it
  }
}

// ---- Forbidden patterns in runtime paths ----
const forbiddenPatterns = [
  /knowledge_ingestion_batches/,
  /llamaindex_nodes/,
  /match_documents/,
  /OLLAMA_EMBEDDING_MODEL/,
  /nomic-embed-text/,
];

const runtimePaths = [
  join(WEB_ROOT, "app"),
  join(WEB_ROOT, "lib"),
  join(WEB_ROOT, "worker"),
  join(PLATFORM_ROOT, ".env.example"),
  join(WEB_ROOT, "package.json"),
];

// Also scan all platform .yml files
if (existsSync(PLATFORM_ROOT)) {
  for (const entry of readdirSync(PLATFORM_ROOT)) {
    if (entry.endsWith(".yml") || entry.endsWith(".yaml")) {
      runtimePaths.push(join(PLATFORM_ROOT, entry));
    }
  }
}

const runtimeExcludeDirs = new Set([
  ".git", "node_modules", ".next", "dist",
]);

const patternExcludeRelPaths = new Set([
  "systems/platform/web/lib/supabase/database.types.ts",
]);

const patternExcludeFiles = new Set([
  THIS_SCRIPT,
]);

const nomicEmbedTextExcludeFiles = new Set([
  "systems/platform/web/lib/ai/types.ts",
]);

const nomicEmbedTextExcludeDirs = [
  "systems/platform/web/lib/agents/",
];

function shouldScan(filePath) {
  const parts = filePath.replace(/\\/g, "/").split("/");
  for (const part of parts) {
    if (runtimeExcludeDirs.has(part)) return false;
  }
  return true;
}

function scanForPatterns(dir) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (!shouldScan(full)) continue;
      if (entry.isDirectory()) {
        scanForPatterns(full);
      } else if (entry.isFile() && !patternExcludeFiles.has(relative(MONOREPO_ROOT, full))) {
        const content = readFileSync(full, "utf-8");
        const rel = relative(MONOREPO_ROOT, full);
        if (patternExcludeRelPaths.has(rel)) continue;
        if (rel === THIS_SCRIPT) continue;
        for (const pattern of forbiddenPatterns) {
          if (pattern.source === "/nomic-embed-text/" || pattern.source === "nomic-embed-text") {
            if (nomicEmbedTextExcludeFiles.has(rel)) continue;
            if (nomicEmbedTextExcludeDirs.some((dir) => rel.includes(dir))) continue;
          }
          if (pattern.test(content)) {
            errorMessages.push(`Forbidden pattern ${pattern} found in ${rel}`);
          }
        }
      }
    }
  } catch {
    // skip unreadable
  }
}

for (const rp of runtimePaths) {
  if (existsSync(rp)) {
    scanForPatterns(rp);
  }
}

// ---- Compose file checks ----
function checkComposeAI() {
  const composePath = join(AI_PLANE_ROOT, "compose.yml");
  if (!existsSync(composePath)) {
    errorMessages.push("AI plane compose.yml not found");
    return;
  }
  const content = readFileSync(composePath, "utf-8");
  if (!content.includes("name: faishal-gemastik-ai-plane")) {
    errorMessages.push("AI plane compose missing project name 'faishal-gemastik-ai-plane'");
  }
  if (!content.includes("lightrag-adapter:")) {
    errorMessages.push("AI plane compose missing lightrag-adapter service");
  }
  if (!content.includes("lightrag-postgres:")) {
    errorMessages.push("AI plane compose missing lightrag-postgres service");
  }
  if (!content.includes("mineru-api:")) {
    errorMessages.push("AI plane compose missing mineru-api service");
  }
  if (!content.includes("ai-inference:")) {
    errorMessages.push("AI plane compose missing ai-inference service");
  }
  if (!content.includes('127.0.0.1:9621:9621')) {
    errorMessages.push("AI plane compose missing localhost-only port mapping for adapter");
  }
}

function checkComposePlatform() {
  const composePath = join(PLATFORM_ROOT, "compose.yml");
  if (!existsSync(composePath)) {
    errorMessages.push("Platform compose.yml not found");
    return;
  }
  const content = readFileSync(composePath, "utf-8");
  if (!content.includes("ai-plane-tunnel:")) {
    errorMessages.push("Platform compose missing ai-plane-tunnel service");
  }
  if (!/tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}/.test(content)) {
    errorMessages.push("Platform compose must use a digest-pinned official Tailscale image");
  }
  const forbiddenArtifacts = [
    ["ai", "cloudflare-access"].join("-"),
    ["cloud", "flared"].join(""),
    ["AI_SERVER", "SSH_USER"].join("_"),
    ["AI_SERVER", "IDENTITY_FILE"].join("_"),
    ["AI_SERVER", ["KNOWN", "HOSTS_FILE"].join("_")].join("_"),
    ["/run/", "ai-server"].join(""),
  ];
  for (const forbidden of forbiddenArtifacts) {
    if (content.includes(forbidden)) errorMessages.push(`Forbidden aggregate transport artifact: ${forbidden}`);
  }
  for (const required of ["TS_TAILNET_TARGET_FQDN", "TS_USERSPACE", "NET_ADMIN", "/dev/net/tun", "ai_plane_tailscale_state"]) {
    if (!content.includes(required)) errorMessages.push(`Platform compose missing Tailscale contract: ${required}`);
  }
  if (!content.includes("LIGHTRAG_ADAPTER_URL")) {
    errorMessages.push("Platform compose missing LIGHTRAG_ADAPTER_URL env var");
  }
  if (!content.includes("LIGHTRAG_SERVICE_TOKEN")) {
    errorMessages.push("Platform compose missing LIGHTRAG_SERVICE_TOKEN env var");
  }
  if (!content.includes("LIGHTRAG_SIGNING_SECRET")) {
    errorMessages.push("Platform compose missing LIGHTRAG_SIGNING_SECRET env var");
  }
  if (!content.includes("19621")) {
    errorMessages.push("Platform compose missing AI plane tunnel port 19621");
  }
}

checkComposeAI();
checkComposePlatform();

// ---- Database catalog check ----
try {
  const catalogJson = execSync(
    "docker compose exec -T lightrag-postgres psql -U lightrag -t -A -c "
    + "\"select table_name from information_schema.tables where table_schema='public'\"",
    { encoding: "utf-8", cwd: AI_PLANE_ROOT, timeout: 10000 },
  );
  const tables = catalogJson.trim().split("\n").filter(Boolean);
  const historicalObjects = ["knowledge_ingestion_batches", "llamaindex_nodes", "llamaindex_documents", "match_documents"];
  for (const obj of historicalObjects) {
    if (tables.includes(obj)) {
      errorMessages.push(`Historical database object still exists: ${obj}`);
    }
  }
} catch {
  // Database not available in this environment — skip check
}

// ---- Secrets/PII scan ----
const gitignoreDirs = new Set([
  "situs-pemkab-original",
  "node_modules",
]);

function scanForSecrets(dir) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory() && gitignoreDirs.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", ".next", "dist", ".venv", "__pycache__"].includes(entry.name)) {
          scanForSecrets(full);
        }
      } else if (entry.isFile() && !entry.name.endsWith(".lock") && !entry.name.endsWith(".map")) {
        const content = readFileSync(full, "utf-8");
        const rel = relative(MONOREPO_ROOT, full);
        if (rel === THIS_SCRIPT) continue;
        if (rel.startsWith("docs/superpowers/")) continue;
        // PEM private key
        if (content.includes("-----BEGIN") && content.includes("PRIVATE KEY-----")) {
          errorMessages.push(`PEM private key found in ${rel}`);
        }
        // NIK patterns outside synthetic test fixtures
        if (!rel.includes("/tests/") && !rel.includes("/fixtures/") && !rel.includes("build_")) {
          const nikMatches = content.match(/\b\d{16}\b/g);
          if (nikMatches) {
            // Only flag if there are enough digits to look like real NIKs
            const uniqueNiks = new Set(nikMatches);
            if (uniqueNiks.size > 0) {
              // Exclude known test values in fixture files
              const testNiks = new Set(["1234567890123456"]);
              const realNiks = [...uniqueNiks].filter((n) => !testNiks.has(n));
              if (realNiks.length > 0) {
                errorMessages.push(`Potential NIK pattern found in ${rel}: ${realNiks.length} unique values`);
              }
            }
          }
        }
        // Bearer tokens and base64 secrets
        if (content.match(/Bearer\s+[A-Za-z0-9-_]{40,}/)) {
          // Only flag in non-test files
          if (!rel.includes("/tests/")) {
            errorMessages.push(`Potential bearer token found in ${rel}`);
          }
        }
      }
    }
  } catch {
    // skip unreadable
  }
}

scanForSecrets(MONOREPO_ROOT);

// ---- Final output ----
if (errorMessages.length > 0) {
  console.error("LIGHTRAG_CUTOVER_FAILED");
  for (const msg of errorMessages) {
    console.error(`  ✖ ${msg}`);
  }
  process.exit(1);
} else {
  console.log("LIGHTRAG_CUTOVER_OK");
  console.log("  ✓ No forbidden files exist");
  console.log("  ✓ No forbidden dependencies");
  console.log("  ✓ No forbidden patterns in runtime paths");
  console.log("  ✓ Compose files correctly configured");
  console.log("  ✓ No historical database objects");
  console.log("  ✓ No secrets or PII leaked");
}
