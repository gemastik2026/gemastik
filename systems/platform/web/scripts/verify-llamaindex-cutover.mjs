#!/usr/bin/env node

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const WEB_ROOT = resolve(__dirname, "..");
const WEB_SRC = join(WEB_ROOT, "lib");
const WEB_SCRIPTS = join(WEB_ROOT, "scripts");
const WEB_TESTS = join(WEB_ROOT, "tests");
const WEB_WORKER = join(WEB_ROOT, "worker");
const SRC_ROOTS = [WEB_SRC, WEB_SCRIPTS, WEB_TESTS, WEB_WORKER];

const PLATFORM_ROOT = resolve(WEB_ROOT, "..");
const MONOREPO_ROOT = resolve(PLATFORM_ROOT, "..", "..");

const EXCLUDE_DIRS = new Set([
  ".git", ".next", "dist", "node_modules",
  "specs", "plans",
]);

const LEGACY_SYMBOLS = [
  "CitizenOrchestrator",
  "createCitizenRuntimePorts",
  "CitizenTurnResult",
];
const PROC_TURN_SYMBOL = "processTurn(";

const LEGACY_STRING_LITERALS = [
  "field:",
  "review:",
  "confirm:",
];

const LEGACY_IMPORTS = [
  "@/lib/ai/gateway",
  "@/lib/knowledge/retrieval",
];

const LEGACY_FUNCTIONS = [
  "retrieveKnowledge",
  "chunkDocument",
];

const LEGACY_DB_REFS = [
  "knowledge_chunks",
  "match_knowledge_chunks",
];

const REQUIRED_DEPENDENCIES = [
  "llamaindex",
  "@llamaindex/ollama",
];

const OBSOLETE_ENV = "PPID_MCP_ENDPOINT";

const THIS_SCRIPT = relative(MONOREPO_ROOT, new URL(import.meta.url).pathname);
const errorMessages = [];

function shouldScan(filePath) {
  const parts = filePath.replace(/\\/g, "/").split("/");
  for (const part of parts) {
    if (EXCLUDE_DIRS.has(part)) return false;
  }
  return true;
}

function collectFiles(dir, results = []) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (!shouldScan(fullPath)) continue;
      if (entry.isDirectory()) {
        collectFiles(fullPath, results);
      } else if (
        entry.isFile() &&
        /\.(ts|tsx|mjs|json)$/.test(entry.name)
      ) {
        results.push(fullPath);
      }
    }
  } catch {
    // skip unreadable
  }
  return results;
}

function checkFile(filePath) {
  const content = readFileSync(filePath, "utf-8");
  const relPath = relative(MONOREPO_ROOT, filePath);
  const isTsTsx = /\.(ts|tsx)$/.test(filePath);
  const isSource = relPath.startsWith("systems/platform/web/lib");
  const isTest = relPath.includes("/tests/");

  for (const symbol of LEGACY_SYMBOLS) {
    if (content.includes(symbol)) {
      errorMessages.push(`${relPath}: contains legacy symbol "${symbol}"`);
    }
  }

  if (content.includes(PROC_TURN_SYMBOL)) {
    errorMessages.push(`${relPath}: contains legacy symbol "${PROC_TURN_SYMBOL}"`);
  }

  if (isTsTsx && (isSource || isTest)) {
    for (const literal of LEGACY_STRING_LITERALS) {
      const regex = new RegExp(
        `["'\`]${literal.replace(":", "\\:")}`,
      );
      if (regex.test(content)) {
        errorMessages.push(
          `${relPath}: contains legacy command prefix "${literal}" in string literal`,
        );
      }
    }
  }

  for (const imp of LEGACY_IMPORTS) {
    if (content.includes(imp)) {
      errorMessages.push(`${relPath}: imports legacy module "${imp}"`);
    }
  }

  for (const fn of LEGACY_FUNCTIONS) {
    if (content.includes(fn)) {
      errorMessages.push(`${relPath}: uses legacy function "${fn}"`);
    }
  }

  const isGeneratedTypes = relPath.endsWith("database.types.ts");
  if (isSource && !isTest && !isGeneratedTypes) {
    for (const dbRef of LEGACY_DB_REFS) {
      if (content.includes(dbRef)) {
        errorMessages.push(
          `${relPath}: references legacy database "${dbRef}"`,
        );
      }
    }
  }

  if (
    isTsTsx &&
    (content.includes('"use client"') || content.includes("'use client'"))
  ) {
    if (content.includes("server-only")) {
      errorMessages.push(
        `${relPath}: client component imports "server-only" module`,
      );
    }
  }

  if (content.includes(OBSOLETE_ENV)) {
    errorMessages.push(`${relPath}: references obsolete env var "${OBSOLETE_ENV}"`);
  }
}

function checkPackageJson() {
  const pkgPath = join(WEB_ROOT, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  for (const dep of REQUIRED_DEPENDENCIES) {
    if (!allDeps[dep]) {
      errorMessages.push(
        `Missing required LlamaIndex dependency: "${dep}" in web/package.json`,
      );
    }
  }
  const lockfilePath = join(MONOREPO_ROOT, "package-lock.json");
  if (statSync(lockfilePath, { throwIfNoEntry: false })) {
    const lockContent = readFileSync(lockfilePath, "utf-8");
    for (const dep of REQUIRED_DEPENDENCIES) {
      if (!lockContent.includes(`"${dep}"`)) {
        errorMessages.push(
          `Missing required LlamaIndex dependency in lockfile: "${dep}"`,
        );
      }
    }
  }
}

function checkConfigFiles() {
  const configFiles = [
    join(PLATFORM_ROOT, "compose.yml"),
    join(PLATFORM_ROOT, "compose.dev.yml"),
    join(PLATFORM_ROOT, ".env.example"),
    join(MONOREPO_ROOT, "compose.yml"),
    join(MONOREPO_ROOT, "compose.dev.yml"),
    join(MONOREPO_ROOT, ".env.example"),
  ];
  for (const cf of configFiles) {
    if (statSync(cf, { throwIfNoEntry: false })) {
      const content = readFileSync(cf, "utf-8");
      if (content.includes(OBSOLETE_ENV)) {
        errorMessages.push(
          `${relative(MONOREPO_ROOT, cf)}: references obsolete env var "${OBSOLETE_ENV}"`,
        );
      }
    }
  }
}

const allFiles = [];
for (const root of SRC_ROOTS) {
  collectFiles(root, allFiles);
}

for (const file of allFiles) {
  const rel = relative(MONOREPO_ROOT, file);
  if (rel === THIS_SCRIPT) continue;
  checkFile(file);
}

checkPackageJson();
checkConfigFiles();

if (errorMessages.length > 0) {
  console.error("LLAMAINDEX_CUTOVER_FAILED");
  for (const msg of errorMessages) {
    console.error(`  ✖ ${msg}`);
  }
  process.exit(1);
} else {
  console.log("LLAMAINDEX_CUTOVER_OK");
  console.log("  ✓ No legacy citizen-runtime symbols found");
  console.log("  ✓ No legacy command prefixes in source strings");
  console.log("  ✓ No legacy imports or functions");
  console.log("  ✓ No legacy database references in application source");
  console.log("  ✓ No client imports of server-only modules");
  console.log("  ✓ All required LlamaIndex dependencies present");
  console.log("  ✓ No obsolete PPID_MCP_ENDPOINT references");
}
