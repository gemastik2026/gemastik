import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestFile, isSharedTestHelper } from "../quality-protected-paths.mjs";

const TEST_CONFIG = [
  /(?:^|\/)vitest\.config\.[cm]?[jt]s$/,
  /(?:^|\/)vite\.config\.test\.[cm]?[jt]s$/,
  /(?:^|\/)pyproject\.toml$/,
  /(?:^|\/)package\.json$/,
];
const COLLECTION_KEYWORDS =
  /\b(?:include|exclude|excludeFiles|testpaths|testMatch|testPathIgnorePatterns|collect|skip|only|ignore|python_files|addopts|basetemp|fileParallelism|passWithNoTests)\b/i;
const ONLY_PATTERNS = [/\b(?:describe|it|test|suite)\.only\s*\(/g, /\b(?:fdescribe|fit)\s*\(/g];
const SKIP_PATTERNS = [
  /\b(?:describe|it|test|suite)\.skip(?:If)?\s*\(/g,
  /\b(?:xdescribe|xit|xtest)\s*\(/g,
  /pytest\.mark\.skip(?:if)?\b/g,
  /@unittest\.skip\b/g,
  /\bpytestmark\s*=\s*pytest\.mark\.skip(?:if)?\b/g,
];

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function treeFiles(root, revision) {
  if (revision === "WORKTREE") {
    return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
      .split("\0")
      .filter((file) => file && existsSync(path.join(root, file)));
  }
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean);
}

function readFile(root, revision, file) {
  if (revision === "WORKTREE") return readFileSync(path.join(root, file), "utf8");
  return git(root, ["show", `${revision}:${file}`]);
}

function lineOf(content, index) {
  return content.slice(0, index).split("\n").length;
}

function collectPatterns(content, patterns, kind, file) {
  const found = [];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const token = match[0].replace(/\s+/g, " ").trim();
      found.push({ kind, file, line: lineOf(content, match.index ?? 0), token });
    }
  }
  return found;
}

function extractTestNames(content, file) {
  const names = [];
  if (file.endsWith(".py")) {
    for (const match of content.matchAll(/^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm)) {
      names.push(match[1]);
    }
    return names;
  }
  if (file.endsWith(".bats")) {
    for (const match of content.matchAll(/^\s*@test\s+["']([^"']+)["']/gm)) {
      names.push(match[1]);
    }
    return names;
  }
  const pattern =
    /\b(?:describe|it|test|suite)(?:\.[A-Za-z]+(?:\([^)]*\))?)*\s*\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  for (const match of content.matchAll(pattern)) {
    names.push(match[2].replace(/\s+/g, " ").trim());
  }
  return names;
}

function suiteGroup(file) {
  const workspace = [
    "packages/mcp-apps",
    "systems/platform/web",
    "systems/platform/api",
    "systems/ppid/api",
    "systems/ppid/mcp-server",
    "systems/ppid/web",
    "systems/dukcapil/api",
    "systems/dukcapil/mcp-server",
    "systems/dpmptsp/api",
    "systems/dpmptsp/mcp-server",
    "systems/ai-plane",
  ].find((item) => file.startsWith(`${item}/`));
  if (!workspace) return `root:${path.posix.dirname(file)}`;
  const rest = file.slice(workspace.length + 1);
  const parts = rest.split("/");
  if (workspace === "systems/ai-plane" && parts[0] === "tests" && parts.length > 2) {
    return `${workspace}:${parts[1]}`;
  }
  if (parts[0] === "tests" || parts[0] === "test") {
    const category = /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rest)
      ? "root"
      : parts.length > 2
        ? parts[1]
        : "root";
    return `${workspace}:${category}`;
  }
  return `${workspace}:other`;
}

export function collectTestInventory(root, revision) {
  const files = treeFiles(root, revision);
  const testFiles = files.filter((file) => isTestFile(file));
  const details = [];
  const only = [];
  const skips = [];
  const groups = new Map();
  for (const file of testFiles) {
    let content = "";
    try {
      content = readFile(root, revision, file);
    } catch {
      continue;
    }
    const tests = extractTestNames(content, file);
    const fileOnly = collectPatterns(content, ONLY_PATTERNS, "only", file);
    const fileSkips = collectPatterns(content, SKIP_PATTERNS, "skip", file);
    only.push(...fileOnly);
    skips.push(...fileSkips);
    const group = suiteGroup(file);
    groups.set(group, (groups.get(group) ?? 0) + Math.max(1, tests.length));
    details.push({ file, tests, only: fileOnly, skips: fileSkips });
  }
  const helpers = files.filter((file) => isSharedTestHelper(file));
  return {
    revision,
    testFiles,
    details,
    only,
    skips,
    helpers,
    groups: Object.fromEntries([...groups.entries()].sort()),
    testCount: details.reduce((total, item) => total + item.tests.length, 0),
  };
}

function skipKey(skip) {
  return `${skip.file}:${skip.token}`;
}

function multisetDifference(before, after, key) {
  const counts = new Map();
  for (const item of before) {
    const k = key(item);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const item of after) {
    const k = key(item);
    counts.set(k, (counts.get(k) ?? 0) - 1);
  }
  return [...counts.entries()].filter(([, count]) => count > 0).map(([k]) => k);
}

function changedCollectionFiles(root, base, candidate) {
  const raw = git(root, ["diff", "--no-renames", "--name-status", "-z", base, candidate, "--"]);
  const parts = raw.split("\0").filter(Boolean);
  const changed = [];
  for (let index = 0; index < parts.length; index += 2) {
    const status = parts[index]?.at(0);
    const file = parts[index + 1];
    if (!file) continue;
    if (!TEST_CONFIG.some((pattern) => pattern.test(file))) continue;
    if (file.endsWith("/package.json") || file === "package.json") {
      let before = "";
      let after = "";
      try {
        before = readFile(root, base, file);
        after = readFile(root, candidate, file);
      } catch {
        changed.push({ file, reason: "manifest tes berubah" });
        continue;
      }
      try {
        const beforeScripts = JSON.parse(before).scripts ?? {};
        const afterScripts = JSON.parse(after).scripts ?? {};
        const testKeys = new Set(
          [...Object.keys(beforeScripts), ...Object.keys(afterScripts)].filter((key) =>
            /^(?:test|verify:\[?test|ci:test)/.test(key),
          ),
        );
        if (
          [...testKeys].some(
            (key) => JSON.stringify(beforeScripts[key]) !== JSON.stringify(afterScripts[key]),
          )
        ) {
          changed.push({ file, reason: "perintah tes berubah" });
        }
      } catch {
        changed.push({ file, reason: "manifest tes tidak valid" });
      }
      continue;
    }
    const diff = git(root, ["diff", "--no-ext-diff", "--unified=0", base, candidate, "--", file]);
    const changedLines = diff
      .split("\n")
      .filter((line) => /^[+-]/.test(line) && !/^[+-]{3}/.test(line))
      .join("\n");
    if (!changedLines || COLLECTION_KEYWORDS.test(changedLines)) {
      changed.push({ file, status, reason: "filter atau konfigurasi koleksi tes berubah" });
    }
  }
  return changed;
}

export function compareTestInventory(root, base, candidate) {
  const before = collectTestInventory(root, base);
  const after = collectTestInventory(root, candidate);
  const beforeFiles = new Set(before.testFiles);
  const afterFiles = new Set(after.testFiles);
  const removedFiles = [...beforeFiles].filter((file) => !afterFiles.has(file)).sort();
  const addedFiles = [...afterFiles].filter((file) => !beforeFiles.has(file)).sort();
  const beforeDetail = new Map(before.details.map((item) => [item.file, item]));
  const afterDetail = new Map(after.details.map((item) => [item.file, item]));
  const removedTests = [];
  const addedTests = [];
  for (const file of [...beforeFiles].sort()) {
    if (!afterFiles.has(file)) continue;
    const oldNames = beforeDetail.get(file)?.tests ?? [];
    const newNames = afterDetail.get(file)?.tests ?? [];
    const oldCounts = new Map();
    for (const name of oldNames) oldCounts.set(name, (oldCounts.get(name) ?? 0) + 1);
    for (const name of newNames) oldCounts.set(name, (oldCounts.get(name) ?? 0) - 1);
    for (const [name, count] of oldCounts) {
      if (count > 0) removedTests.push({ file, name });
      if (count < 0) addedTests.push({ file, name });
    }
  }
  const removedSkips = multisetDifference(before.skips, after.skips, skipKey);
  const newSkips = multisetDifference(after.skips, before.skips, skipKey);
  const missingSuites = Object.entries(before.groups)
    .filter(([group, count]) => count > 0 && !(after.groups[group] > 0))
    .map(([group]) => group);
  const collectionChanges = changedCollectionFiles(root, base, candidate);
  const hardViolations = [];
  if (after.only.length > 0) {
    hardViolations.push(
      ...after.only.map((item) => `Tes .only tidak diizinkan: ${item.file}:${item.line}`),
    );
  }
  hardViolations.push(...missingSuites.map((group) => `Suite wajib hilang: ${group}`));
  const policyReviewRequired =
    removedFiles.length > 0 ||
    removedTests.length > 0 ||
    newSkips.length > 0 ||
    collectionChanges.length > 0;
  return {
    baseCount: before.testCount,
    candidateCount: after.testCount,
    baseFiles: before.testFiles.length,
    candidateFiles: after.testFiles.length,
    removedFiles,
    addedFiles,
    removedTests,
    addedTests,
    newSkips,
    removedSkips,
    only: after.only,
    missingSuites,
    collectionChanges,
    changedTestFiles: [
      ...new Set([
        ...removedFiles,
        ...addedFiles,
        ...removedTests.map((item) => item.file),
        ...addedTests.map((item) => item.file),
      ]),
    ].sort(),
    hardViolations,
    policyReviewRequired,
  };
}

export function formatTestChanges(report) {
  const lines = [];
  lines.push("### Perubahan inventaris tes");
  lines.push("");
  lines.push(`Jumlah tes: ${report.baseCount} -> ${report.candidateCount}`);
  lines.push(`File tes: ${report.baseFiles} -> ${report.candidateFiles}`);
  if (report.changedTestFiles.length > 0) {
    lines.push("");
    lines.push(`File tes berubah (${report.changedTestFiles.length}):`);
    for (const file of report.changedTestFiles) lines.push(`- \`${file}\``);
  }
  if (report.removedFiles.length > 0) {
    lines.push("");
    lines.push(`File tes dihapus (${report.removedFiles.length}):`);
    for (const file of report.removedFiles) lines.push(`- \`${file}\``);
  }
  if (report.removedTests.length > 0) {
    lines.push("");
    lines.push(`Tes dihapus (${report.removedTests.length}):`);
    for (const item of report.removedTests.slice(0, 50)) {
      lines.push(`- \`${item.file}\`: ${item.name}`);
    }
  }
  if (report.addedFiles.length > 0) {
    lines.push("");
    lines.push(`File tes ditambah (${report.addedFiles.length}):`);
    for (const file of report.addedFiles) lines.push(`- \`${file}\``);
  }
  if (report.newSkips.length > 0) {
    lines.push("");
    lines.push(`Skip baru (${report.newSkips.length}):`);
    for (const skip of report.newSkips) lines.push(`- ${skip}`);
  }
  if (report.collectionChanges.length > 0) {
    lines.push("");
    lines.push("Konfigurasi koleksi tes berubah:");
    for (const item of report.collectionChanges) {
      lines.push(`- \`${item.file}\`: ${item.reason}`);
    }
  }
  if (report.hardViolations.length > 0) {
    lines.push("");
    lines.push("Pelanggaran keras:");
    for (const item of report.hardViolations) lines.push(`- ${item}`);
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const [base, candidate] = process.argv.slice(2);
  if (!base || !candidate) {
    console.error("Pemakaian: node scripts/ci/test-inventory.mjs <base-sha> <candidate-sha>");
    process.exit(1);
  }
  const report = compareTestInventory(process.cwd(), base, candidate);
  const summary = formatTestChanges(report);
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const fs = await import("node:fs");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (report.hardViolations.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
