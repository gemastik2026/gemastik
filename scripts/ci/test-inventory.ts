import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestFile, isSharedTestHelper } from "../quality-protected-paths.ts";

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
  /\b(?:describe|it|test|suite)\.skip(?:If)?\b/g,
  /\b(?:describe|it|test|suite)\.todo\b/g,
  /\b(?:xdescribe|xit|xtest)\s*\(/g,
  /pytest\.mark\.skip(?:if)?\b/g,
  /@unittest\.skip\b/g,
  /\bpytestmark\s*=\s*pytest\.mark\.skip(?:if)?\b/g,
];
const TEST_BASE_NAMES = new Set(["describe", "it", "test", "suite"]);
const DESCRIBE_NAMES = new Set(["describe", "suite"]);
const EXTRA_CALL_MODIFIERS = new Set(["each", "for", "skipIf", "runIf"]);
const REGEX_PREFIX_WORDS = new Set([
  "return",
  "case",
  "throw",
  "else",
  "do",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "yield",
  "await",
]);
const REGEX_PREFIX_PUNCTUATION = new Set([
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
]);

type TokenType = "string" | "template" | "number" | "regex" | "identifier" | "punctuation";

interface Token {
  type: TokenType;
  value: string;
  start: number;
  dynamic?: boolean | undefined;
}

export interface TestEntry {
  id: string;
  file: string;
  path: string[];
  title: string;
  dynamic: boolean;
}

export interface PatternMatch {
  kind: "only" | "skip";
  file: string;
  line: number;
  token: string;
}

export interface TestFileDetail {
  file: string;
  tests: string[];
  entries: TestEntry[];
  testIds: string[];
  only: PatternMatch[];
  skips: PatternMatch[];
}

export interface TestInventory {
  revision: string;
  testFiles: string[];
  details: TestFileDetail[];
  only: PatternMatch[];
  skips: PatternMatch[];
  helpers: string[];
  duplicates: Array<{ id: string; count: number }>;
  testIds: string[];
  groups: Record<string, number>;
  testCount: number;
}

export interface CollectionChange {
  file: string;
  status?: string | undefined;
  reason: string;
}

export interface CompareTestInventoryReport {
  baseCount: number;
  candidateCount: number;
  baseFiles: number;
  candidateFiles: number;
  removedFiles: string[];
  addedFiles: string[];
  removedTests: Array<{ file: string; name: string }>;
  addedTests: Array<{ file: string; name: string }>;
  newSkips: string[];
  removedSkips: string[];
  only: PatternMatch[];
  missingSuites: string[];
  duplicates: Array<{ id: string; count: number }>;
  collectionChanges: CollectionChange[];
  changedTestFiles: string[];
  hardViolations: string[];
  policyReviewRequired: boolean;
}

export interface VitestTest {
  id: string;
  file: string;
  path: string[];
  title: string;
  status: string;
}

export interface VitestFile {
  file: string;
  status: string;
  tests: VitestTest[];
}

export interface VitestSummary {
  files: number;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export interface VitestReport {
  success: boolean;
  files: VitestFile[];
  tests: VitestTest[];
  summary: VitestSummary;
  reason?: string | undefined;
  unhandledErrors?: string[] | undefined;
}

export interface VitestValidationResult {
  ok: boolean;
  violations: string[];
  missing: string[];
  skipped: string[];
  failed: string[];
  duplicates: Array<{ id: string; count: number }>;
  summary: VitestSummary & { expectedTests: number; expectedFiles: number };
}

export interface SuiteTests {
  workspace: string;
  script: string;
  files: string[];
  entries: TestEntry[];
  inventory: TestInventory | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseScripts(text: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!isRecord(raw)) throw new Error("Manifest package tidak valid");
  const scripts = raw["scripts"];
  if (scripts === undefined || scripts === null) return {};
  if (!isRecord(scripts)) throw new Error("Manifest scripts tidak valid");
  return scripts;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

function treeFiles(root: string, revision: string): string[] {
  if (revision === "WORKTREE") {
    return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
      .split("\0")
      .filter((file) => file && existsSync(path.join(root, file)));
  }
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean);
}

function readFile(root: string, revision: string, file: string): string {
  if (revision === "WORKTREE") return readFileSync(path.join(root, file), "utf8");
  return git(root, ["show", `${revision}:${file}`]);
}

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split("\n").length;
}

function collectPatterns(
  content: string,
  patterns: RegExp[],
  kind: "only" | "skip",
  file: string,
): PatternMatch[] {
  const found: PatternMatch[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const token = match[0].replace(/\s+/g, " ").trim();
      const line = lineOf(content, match.index);
      const key = `${file}:${String(line)}:${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ kind, file, line, token });
    }
  }
  return found;
}

function isWordStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

function isWordPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function skipQuoted(source: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return source.length;
}

function skipTemplateExpression(source: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < source.length && depth > 0) {
    const char = source[index] ?? "";
    if (char === "'" || char === '"') {
      index = skipQuoted(source, index, char);
      continue;
    }
    if (char === "`") {
      index += 1;
      while (index < source.length) {
        const inner = source[index] ?? "";
        if (inner === "\\") {
          index += 2;
          continue;
        }
        if (inner === "`") {
          index += 1;
          break;
        }
        if (inner === "$" && source[index + 1] === "{") {
          index = skipTemplateExpression(source, index + 2);
          continue;
        }
        index += 1;
      }
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    index += 1;
  }
  return index;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const push = (token: Token): void => {
    tokens.push(token);
  };
  const regexAllowed = (): boolean => {
    const previous = tokens.at(-1);
    if (!previous) return true;
    if (previous.type === "string" || previous.type === "template" || previous.type === "number") {
      return false;
    }
    if (previous.type === "regex") return false;
    if (previous.type === "identifier") return REGEX_PREFIX_WORDS.has(previous.value);
    return REGEX_PREFIX_PUNCTUATION.has(previous.value);
  };
  while (index < source.length) {
    const char = source[index] ?? "";
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (char === "'" || char === '"') {
      const start = index;
      index += 1;
      let value = "";
      while (index < source.length) {
        const current = source[index] ?? "";
        if (current === "\\") {
          const escaped = source[index + 1] ?? "";
          const replacements: Record<string, string> = {
            n: "\n",
            r: "\r",
            t: "\t",
            b: "\b",
            f: "\f",
            v: "\v",
          };
          value += replacements[escaped] ?? escaped;
          index += 2;
          continue;
        }
        if (current === char) {
          index += 1;
          break;
        }
        value += current;
        index += 1;
      }
      push({ type: "string", value, start });
      continue;
    }
    if (char === "`") {
      const start = index;
      index += 1;
      let value = "";
      let dynamic = false;
      while (index < source.length) {
        const current = source[index] ?? "";
        if (current === "\\") {
          const escaped = source[index + 1] ?? "";
          const replacements: Record<string, string> = {
            n: "\n",
            r: "\r",
            t: "\t",
            b: "\b",
            f: "\f",
            v: "\v",
          };
          value += replacements[escaped] ?? escaped;
          index += 2;
          continue;
        }
        if (current === "`") {
          index += 1;
          break;
        }
        if (current === "$" && source[index + 1] === "{") {
          dynamic = true;
          value += "\u0000";
          index = skipTemplateExpression(source, index + 2);
          continue;
        }
        value += current;
        index += 1;
      }
      push({ type: "template", value, dynamic, start });
      continue;
    }
    if (char === "/" && regexAllowed() && tokens.at(-1)?.value !== "<") {
      const start = index;
      index += 1;
      let inClass = false;
      while (index < source.length) {
        const current = source[index] ?? "";
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        else if (current === "/" && !inClass) {
          index += 1;
          break;
        } else if (current === "\n") {
          break;
        }
        index += 1;
      }
      while (index < source.length && /[A-Za-z]/.test(source[index] ?? "")) index += 1;
      push({ type: "regex", value: source.slice(start, index), start });
      continue;
    }
    if (isWordStart(char)) {
      const start = index;
      index += 1;
      while (index < source.length && isWordPart(source[index] ?? "")) index += 1;
      push({ type: "identifier", value: source.slice(start, index), start });
      continue;
    }
    if (/[0-9]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9A-Za-z_.]/.test(source[index] ?? "")) {
        if (source[index] === "." && !/[0-9]/.test(source[index + 1] ?? "")) break;
        index += 1;
      }
      push({ type: "number", value: source.slice(start, index), start });
      continue;
    }
    push({ type: "punctuation", value: char, start: index });
    index += 1;
  }
  return tokens;
}

function skipBalancedParentheses(tokens: Token[], openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.type !== "punctuation") continue;
    if (token.value === "(") depth += 1;
    else if (token.value === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return tokens.length;
}

function parseDeclaration(
  tokens: Token[],
  start: number,
): { base: string; title: string; dynamic: boolean } | null {
  const base = tokens[start]?.value ?? "";
  let index = start + 1;
  const modifiers: string[] = [];
  while (
    tokens[index]?.type === "punctuation" &&
    tokens[index]?.value === "." &&
    tokens[index + 1]?.type === "identifier"
  ) {
    const modifier = tokens[index + 1]?.value ?? "";
    modifiers.push(modifier);
    index += 2;
    if (
      EXTRA_CALL_MODIFIERS.has(modifier) &&
      tokens[index]?.type === "punctuation" &&
      tokens[index]?.value === "("
    ) {
      index = skipBalancedParentheses(tokens, index);
    }
  }
  if (!(tokens[index]?.type === "punctuation" && tokens[index]?.value === "(")) return null;
  const titleToken = tokens[index + 1];
  if (!titleToken || (titleToken.type !== "string" && titleToken.type !== "template")) return null;
  const afterTitle = tokens[index + 2];
  if (
    !afterTitle ||
    afterTitle.type !== "punctuation" ||
    (afterTitle.value !== "," && afterTitle.value !== ")")
  ) {
    return null;
  }
  const parameterized = modifiers.some((item) => item === "each" || item === "for");
  return {
    base,
    title: titleToken.value,
    dynamic: parameterized || Boolean(titleToken.dynamic),
  };
}

export function extractTestEntries(content: string, file: string): TestEntry[] {
  if (file.endsWith(".py")) {
    return [...content.matchAll(/^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm)].map(
      (match) => {
        const title = match[1] ?? "";
        return {
          id: `${file}::${title}`,
          file,
          path: [],
          title,
          dynamic: false,
        };
      },
    );
  }
  if (file.endsWith(".bats")) {
    return [...content.matchAll(/^\s*@test\s+["']([^"']+)["']/gm)].map((match) => {
      const title = match[1] ?? "";
      return {
        id: `${file}::${title}`,
        file,
        path: [],
        title,
        dynamic: false,
      };
    });
  }
  const tokens = tokenize(content);
  const entries: TestEntry[] = [];
  const braceScopes: string[][] = [];
  let currentPath: string[] = [];
  let pendingDescribe: string[] | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.type === "punctuation") {
      if (token.value === "{") {
        const scope = pendingDescribe ?? currentPath;
        braceScopes.push(scope);
        currentPath = scope;
        pendingDescribe = null;
      } else if (token.value === "}") {
        braceScopes.pop();
        currentPath = braceScopes.at(-1) ?? [];
      }
      continue;
    }
    if (token.type !== "identifier" || !TEST_BASE_NAMES.has(token.value)) continue;
    const previous = tokens[index - 1];
    if (previous?.type === "punctuation" && (previous.value === "." || previous.value === "?")) {
      continue;
    }
    const declaration = parseDeclaration(tokens, index);
    if (!declaration) continue;
    if (DESCRIBE_NAMES.has(declaration.base)) {
      pendingDescribe = [...currentPath, declaration.title];
      continue;
    }
    const describePath = [...currentPath];
    entries.push({
      id: `${file}::${[...describePath, declaration.title].join(" > ")}`,
      file,
      path: describePath,
      title: declaration.title,
      dynamic: declaration.dynamic,
    });
  }
  return entries;
}

function suiteGroup(file: string): string {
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
    return `${workspace}:${parts[1] ?? ""}`;
  }
  if (parts[0] === "tests" || parts[0] === "test") {
    const category = /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rest)
      ? "root"
      : parts.length > 2
        ? (parts[1] ?? "")
        : "root";
    return `${workspace}:${category}`;
  }
  return `${workspace}:other`;
}

function duplicateEntries(entries: TestEntry[]): Array<{ id: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id, count]) => ({ id, count }));
}

export function collectTestInventory(root: string, revision: string): TestInventory {
  const files = treeFiles(root, revision);
  const testFiles = files.filter((file): boolean => isTestFile(file));
  const details: TestFileDetail[] = [];
  const only: PatternMatch[] = [];
  const skips: PatternMatch[] = [];
  const groups = new Map<string, number>();
  for (const file of testFiles) {
    let content: string;
    try {
      content = readFile(root, revision, file);
    } catch {
      continue;
    }
    const entries = extractTestEntries(content, file);
    const tests = entries.map((entry) => [...entry.path, entry.title].join(" > "));
    const fileOnly = collectPatterns(content, ONLY_PATTERNS, "only", file);
    const fileSkips = collectPatterns(content, SKIP_PATTERNS, "skip", file);
    only.push(...fileOnly);
    skips.push(...fileSkips);
    const group = suiteGroup(file);
    groups.set(group, (groups.get(group) ?? 0) + Math.max(1, tests.length));
    details.push({
      file,
      tests,
      entries,
      testIds: entries.map((entry) => entry.id),
      only: fileOnly,
      skips: fileSkips,
    });
  }
  const helpers = files.filter((file): boolean => isSharedTestHelper(file));
  const allEntries = details.flatMap((item) => item.entries);
  return {
    revision,
    testFiles,
    details,
    only,
    skips,
    helpers,
    duplicates: duplicateEntries(allEntries),
    testIds: allEntries.map((entry) => entry.id),
    groups: Object.fromEntries([...groups.entries()].sort()),
    testCount: details.reduce((total, item) => total + item.tests.length, 0),
  };
}

function skipKey(skip: PatternMatch): string {
  return `${skip.file}:${skip.token}`;
}

function multisetDifference<T>(before: T[], after: T[], key: (item: T) => string): string[] {
  const counts = new Map<string, number>();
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

function changedCollectionFiles(root: string, base: string, candidate: string): CollectionChange[] {
  const raw = git(root, ["diff", "--no-renames", "--name-status", "-z", base, candidate, "--"]);
  const parts = raw.split("\0").filter(Boolean);
  const changed: CollectionChange[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const status = parts[index]?.at(0);
    const file = parts[index + 1];
    if (!file) continue;
    if (!TEST_CONFIG.some((pattern) => pattern.test(file))) continue;
    if (file.endsWith("/package.json") || file === "package.json") {
      let before: string;
      let after: string;
      try {
        before = readFile(root, base, file);
        after = readFile(root, candidate, file);
      } catch {
        changed.push({ file, reason: "manifest tes berubah" });
        continue;
      }
      try {
        const beforeScripts = parseScripts(before);
        const afterScripts = parseScripts(after);
        const testKeys = new Set(
          [...Object.keys(beforeScripts), ...Object.keys(afterScripts)].filter((key) =>
            /^(?:test|verify:\[?test|ci:test)/.test(key),
          ),
        );
        if (
          [...testKeys].some((key) => {
            const beforeValue = beforeScripts[key];
            const afterValue = afterScripts[key];
            return JSON.stringify(beforeValue) !== JSON.stringify(afterValue);
          })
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

export function compareTestInventory(
  root: string,
  base: string,
  candidate: string,
): CompareTestInventoryReport {
  const before = collectTestInventory(root, base);
  const after = collectTestInventory(root, candidate);
  const beforeFiles = new Set(before.testFiles);
  const afterFiles = new Set(after.testFiles);
  const removedFiles = [...beforeFiles].filter((file) => !afterFiles.has(file)).sort();
  const addedFiles = [...afterFiles].filter((file) => !beforeFiles.has(file)).sort();
  const beforeDetail = new Map(before.details.map((item) => [item.file, item]));
  const afterDetail = new Map(after.details.map((item) => [item.file, item]));
  const removedTests: Array<{ file: string; name: string }> = [];
  const addedTests: Array<{ file: string; name: string }> = [];
  for (const file of [...beforeFiles].sort()) {
    if (!afterFiles.has(file)) continue;
    const oldNames = beforeDetail.get(file)?.tests ?? [];
    const newNames = afterDetail.get(file)?.tests ?? [];
    const oldCounts = new Map<string, number>();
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
    .filter(([group, count]) => count > 0 && !((after.groups[group] ?? 0) > 0))
    .map(([group]) => group);
  const collectionChanges = changedCollectionFiles(root, base, candidate);
  const hardViolations: string[] = [];
  if (after.only.length > 0) {
    hardViolations.push(
      ...after.only.map((item) => `Tes .only tidak diizinkan: ${item.file}:${String(item.line)}`),
    );
  }
  hardViolations.push(...missingSuites.map((group) => `Suite wajib hilang: ${group}`));
  hardViolations.push(
    ...after.duplicates.map((item) => `ID tes duplikat: ${item.id} (${String(item.count)}x)`),
  );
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
    duplicates: after.duplicates,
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

export function formatTestChanges(report: CompareTestInventoryReport): string {
  const lines: string[] = [];
  lines.push("### Perubahan inventaris tes");
  lines.push("");
  lines.push(`Jumlah tes: ${String(report.baseCount)} -> ${String(report.candidateCount)}`);
  lines.push(`File tes: ${String(report.baseFiles)} -> ${String(report.candidateFiles)}`);
  if (report.changedTestFiles.length > 0) {
    lines.push("");
    lines.push(`File tes berubah (${String(report.changedTestFiles.length)}):`);
    for (const file of report.changedTestFiles) lines.push(`- \`${file}\``);
  }
  if (report.removedFiles.length > 0) {
    lines.push("");
    lines.push(`File tes dihapus (${String(report.removedFiles.length)}):`);
    for (const file of report.removedFiles) lines.push(`- \`${file}\``);
  }
  if (report.removedTests.length > 0) {
    lines.push("");
    lines.push(`Tes dihapus (${String(report.removedTests.length)}):`);
    for (const item of report.removedTests.slice(0, 50)) {
      lines.push(`- \`${item.file}\`: ${item.name}`);
    }
  }
  if (report.addedFiles.length > 0) {
    lines.push("");
    lines.push(`File tes ditambah (${String(report.addedFiles.length)}):`);
    for (const file of report.addedFiles) lines.push(`- \`${file}\``);
  }
  if (report.newSkips.length > 0) {
    lines.push("");
    lines.push(`Skip baru (${String(report.newSkips.length)}):`);
    for (const skip of report.newSkips) lines.push(`- ${skip}`);
  }
  if (report.duplicates.length > 0) {
    lines.push("");
    lines.push(`ID tes duplikat (${String(report.duplicates.length)}):`);
    for (const item of report.duplicates) lines.push(`- \`${item.id}\` (${String(item.count)}x)`);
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

function globRegExp(pattern: string): { test: (value: string) => boolean } {
  const normalized = pattern.replace(/^\.\//, "");
  return {
    test: (value) => path.matchesGlob(value, normalized),
  };
}

function stringArrayFromConfig(content: string, key: "include" | "exclude"): string[] | null {
  const keyPatterns = {
    include: /include\s*:\s*\[([\s\S]*?)\]/,
    exclude: /exclude\s*:\s*\[([\s\S]*?)\]/,
  };
  const matcher = keyPatterns[key];
  const match = matcher.exec(content);
  if (!match) return null;
  const values: string[] = [];
  const body = match[1] ?? "";
  for (const item of body.matchAll(/(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
    values.push((item[2] ?? "").replace(/\\(["'`\\])/g, "$1"));
  }
  return values;
}

function configCandidates(scriptText: string): string[] {
  const explicit = /--config(?:\s+|=)([^\s]+)/.exec(scriptText)?.[1];
  if (explicit) return [explicit];
  if (/test-platform-database\.(?:mjs|ts)/.test(scriptText)) {
    return [
      "vitest.integration.config.ts",
      "vitest.integration.config.mts",
      "vitest.integration.config.js",
      "vitest.integration.config.mjs",
    ];
  }
  return [
    "vitest.config.ts",
    "vitest.config.mts",
    "vitest.config.js",
    "vitest.config.mjs",
    "vitest.config.cjs",
  ];
}

function vitestPositionals(scriptText: string): string[] {
  const parts = scriptText.trim().split(/\s+/);
  if (
    !parts.some(
      (item) => item === "vitest" || item.endsWith("/vitest") || item.endsWith("vitest.mjs"),
    )
  ) {
    return [];
  }
  const runIndex = parts.findIndex((item) => item === "run" || item === "watch");
  const start = runIndex < 0 ? 1 : runIndex + 1;
  const values: string[] = [];
  for (let index = start; index < parts.length; index += 1) {
    const item = parts[index] ?? "";
    if (item === "--config" || item === "--reporter" || item === "--outputFile") {
      index += 1;
      continue;
    }
    if (item.startsWith("-")) continue;
    values.push(item.replace(/^\.\//, "").replace(/\/+$/, ""));
  }
  return values;
}

export function collectSuiteTests(
  root: string,
  workspace: string,
  script: string,
  revision = "WORKTREE",
  inventory: TestInventory | null = null,
): SuiteTests {
  const manifestPath = path.join(root, workspace, "package.json");
  if (!existsSync(manifestPath)) {
    return { workspace, script, files: [], entries: [], inventory };
  }
  const scripts = parseScripts(readFileSync(manifestPath, "utf8"));
  const scriptText = scripts[script];
  if (typeof scriptText !== "string") {
    return {
      workspace,
      script,
      files: [],
      entries: [],
      inventory: inventory ?? collectTestInventory(root, revision),
    };
  }
  const inventoryValue = inventory ?? collectTestInventory(root, revision);
  const workspacePrefix = `${workspace}/`;
  const workspaceTestFiles = inventoryValue.testFiles.filter((file) =>
    file.startsWith(workspacePrefix),
  );
  const resolvedConfig = configCandidates(scriptText)
    .map((candidate) => path.join(root, workspace, candidate))
    .find((candidate) => existsSync(candidate));
  let includes = ["**/*"];
  let excludes: string[] = [];
  if (resolvedConfig) {
    const content = readFileSync(resolvedConfig, "utf8");
    includes = stringArrayFromConfig(content, "include") ?? includes;
    excludes = stringArrayFromConfig(content, "exclude") ?? excludes;
  }
  const includePatterns = includes.map(globRegExp);
  const excludePatterns = excludes.map(globRegExp);
  const positionals = vitestPositionals(scriptText);
  const files = workspaceTestFiles
    .filter((file) => {
      const relative = file.slice(workspacePrefix.length);
      if (!includePatterns.some((pattern) => pattern.test(relative))) return false;
      if (excludePatterns.some((pattern) => pattern.test(relative))) return false;
      if (positionals.length === 0) return true;
      return positionals.some(
        (positional) => relative === positional || relative.startsWith(`${positional}/`),
      );
    })
    .sort();
  const fileSet = new Set(files);
  const entries = inventoryValue.details
    .filter((detail) => fileSet.has(detail.file))
    .flatMap((detail) => detail.entries);
  return { workspace, script, files, entries, inventory: inventoryValue };
}

function normalizeReportFile(root: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  const absolute = path.isAbsolute(value) ? value : path.resolve(root, value);
  return path.relative(root, absolute).split(path.sep).join("/");
}

export function parseVitestReport(input: unknown, root = process.cwd()): VitestReport {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input.replace(/^\uFEFF/, "")) as unknown;
    } catch (error) {
      throw new Error(
        `Laporan Vitest bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  if (!isRecord(raw)) {
    throw new Error("Laporan Vitest tidak memiliki testResults");
  }
  const testResultsRaw = raw["testResults"];
  if (!isUnknownArray(testResultsRaw)) {
    throw new Error("Laporan Vitest tidak memiliki testResults");
  }
  const files: VitestFile[] = [];
  const tests: VitestTest[] = [];
  for (const result of testResultsRaw) {
    if (!isRecord(result)) {
      throw new Error("Entri hasil tes Vitest tidak valid");
    }
    const file = normalizeReportFile(root, result["name"]);
    if (!file) throw new Error("Entri hasil tes Vitest tidak memiliki nama file");
    const assertionsRaw = result["assertionResults"];
    const assertions = isUnknownArray(assertionsRaw) ? assertionsRaw : [];
    const fileTests: VitestTest[] = [];
    for (const assertion of assertions) {
      if (!isRecord(assertion)) {
        throw new Error(`Hasil tes tidak valid pada ${file}`);
      }
      const title = typeof assertion["title"] === "string" ? assertion["title"] : "";
      const rawAncestors = assertion["ancestorTitles"];
      let ancestors: string[] | null = isUnknownArray(rawAncestors)
        ? rawAncestors.filter((item): item is string => typeof item === "string")
        : null;
      if (ancestors === null) {
        const fullName = typeof assertion["fullName"] === "string" ? assertion["fullName"] : "";
        if (fullName.length > 0 && fullName !== title) {
          if (title.length > 0 && fullName.endsWith(` > ${title}`)) {
            ancestors = fullName.slice(0, fullName.length - title.length - 3).split(" > ");
          } else if (title.length > 0 && fullName.endsWith(` ${title}`)) {
            ancestors = [fullName.slice(0, fullName.length - title.length - 1)];
          } else {
            ancestors = [fullName];
          }
        } else {
          ancestors = [];
        }
      }
      const testPath = [...ancestors, title];
      const id = `${file}::${testPath.join(" > ")}`;
      const status = typeof assertion["status"] === "string" ? assertion["status"] : "unknown";
      const test: VitestTest = {
        id,
        file,
        path: ancestors,
        title,
        status,
      };
      fileTests.push(test);
      tests.push(test);
    }
    files.push({
      file,
      status: typeof result["status"] === "string" ? result["status"] : "unknown",
      tests: fileTests,
    });
  }
  const count = (status: string): number => tests.filter((test) => test.status === status).length;
  const rawErrors = raw["unhandledErrors"];
  const unhandledErrors = isUnknownArray(rawErrors)
    ? rawErrors.filter((item): item is string => typeof item === "string")
    : [];
  const reason = typeof raw["reason"] === "string" ? raw["reason"] : undefined;
  const report: VitestReport = {
    success: raw["success"] === true,
    files,
    tests,
    summary: {
      files: files.length,
      total: tests.length,
      passed: count("passed"),
      failed: count("failed"),
      skipped: tests.filter((test) =>
        ["pending", "skipped", "todo", "disabled"].includes(test.status),
      ).length,
    },
  };
  if (reason !== undefined) report.reason = reason;
  if (unhandledErrors.length > 0) report.unhandledErrors = unhandledErrors;
  return report;
}

function dynamicTitleParts(value: string): string[] {
  const parts: string[] = [];
  let literal = "";
  let index = 0;
  while (index < value.length) {
    const char = value[index] ?? "";
    if (char === "\u0000") {
      parts.push(literal);
      literal = "";
      index += 1;
      continue;
    }
    if (char === "%" && /[sdifjo#]/.test(value[index + 1] ?? "")) {
      parts.push(literal);
      literal = "";
      index += 2;
      continue;
    }
    if (char === "$" && /[A-Za-z]/.test(value[index + 1] ?? "")) {
      parts.push(literal);
      literal = "";
      index += 1;
      while (index < value.length && /[A-Za-z0-9_.]/.test(value[index] ?? "")) index += 1;
      continue;
    }
    literal += char;
    index += 1;
  }
  parts.push(literal);
  return parts;
}

function matchesDynamicTitle(patternValue: string, title: string): boolean {
  const parts = dynamicTitleParts(patternValue);
  const first = parts[0] ?? "";
  if (parts.length === 1) return title === first;
  if (!title.startsWith(first)) return false;
  let position = first.length;
  for (const part of parts.slice(1, -1)) {
    const foundAt = title.indexOf(part, position);
    if (foundAt < 0) return false;
    position = foundAt + part.length;
  }
  const tail = parts.at(-1) ?? "";
  return title.length >= position + tail.length && title.endsWith(tail);
}

function matchesExpected(entry: TestEntry, test: VitestTest): boolean {
  if (test.file !== entry.file) return false;
  if (!entry.dynamic) {
    if (test.id === entry.id) return true;
    if (Array.isArray(entry.path) && entry.path.length === 0 && test.title === entry.title) {
      return true;
    }
    return false;
  }
  if (!matchesDynamicTitle(entry.title, test.title)) return false;
  if (!Array.isArray(entry.path) || entry.path.length === 0) return true;
  if (entry.path.length !== test.path.length) return false;
  return entry.path.every((item, index) => item === test.path[index]);
}

function isTestEntry(value: unknown): value is TestEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value["id"] === "string" &&
    typeof value["file"] === "string" &&
    typeof value["title"] === "string" &&
    typeof value["dynamic"] === "boolean" &&
    isUnknownArray(value["path"]) &&
    value["path"].every((item) => typeof item === "string")
  );
}

function isVitestReport(value: unknown): value is VitestReport {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value["tests"]) || !Array.isArray(value["files"])) return false;
  const summary = value["summary"];
  return (
    isRecord(summary) &&
    typeof value["success"] === "boolean" &&
    typeof summary["files"] === "number" &&
    typeof summary["total"] === "number" &&
    typeof summary["passed"] === "number" &&
    typeof summary["failed"] === "number" &&
    typeof summary["skipped"] === "number"
  );
}

export function validateVitestReport(
  reportInput: unknown,
  expectedInput: unknown,
  root = process.cwd(),
): VitestValidationResult {
  const report = isVitestReport(reportInput) ? reportInput : parseVitestReport(reportInput, root);
  const expectedEntriesRaw: unknown = isUnknownArray(expectedInput)
    ? expectedInput
    : isRecord(expectedInput)
      ? expectedInput["entries"]
      : undefined;
  const entries: TestEntry[] = isUnknownArray(expectedEntriesRaw)
    ? expectedEntriesRaw.filter(isTestEntry)
    : [];
  const expectedFilesRaw: unknown =
    !isUnknownArray(expectedInput) && isRecord(expectedInput) ? expectedInput["files"] : undefined;
  const expectedFiles: string[] = isUnknownArray(expectedFilesRaw)
    ? expectedFilesRaw.filter((item): item is string => typeof item === "string")
    : [...new Set(entries.map((entry) => entry.file))];
  const violations: string[] = [];
  if (!report.success) violations.push("Laporan Vitest menandai kegagalan");
  if (report.reason !== undefined && report.reason !== "passed") {
    violations.push(`Lari Vitest berakhir dengan alasan: ${report.reason}`);
  }
  for (const error of report.unhandledErrors ?? []) {
    violations.push(`Galat tak tertangani Vitest: ${error}`);
  }
  if (expectedFiles.length === 0) {
    violations.push("Suite wajib kosong: tidak ada file tes pada cakupan");
  }
  if (entries.length === 0 && expectedFiles.length > 0) {
    violations.push("Suite wajib kosong: tidak ada ID tes wajib pada cakupan");
  }
  if (report.tests.length === 0) {
    violations.push("Suite wajib kosong: laporan Vitest tidak memiliki tes");
  }
  const expectedIds = new Map<string, number>();
  for (const entry of entries) {
    expectedIds.set(entry.id, (expectedIds.get(entry.id) ?? 0) + 1);
  }
  for (const [id, count] of expectedIds) {
    if (count > 1) violations.push(`ID tes wajib duplikat: ${id} (${String(count)}x)`);
  }
  const testIds = new Map<string, number>();
  for (const test of report.tests) {
    testIds.set(test.id, (testIds.get(test.id) ?? 0) + 1);
  }
  for (const [id, count] of testIds) {
    if (count > 1) violations.push(`ID tes duplikat: ${id} (${String(count)}x)`);
  }
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const test of report.tests) {
    if (test.status === "passed") continue;
    if (test.status === "failed") {
      failed.push(test.id);
      violations.push(`Tes gagal: ${test.id}`);
      continue;
    }
    if (["pending", "skipped", "todo", "disabled"].includes(test.status)) {
      skipped.push(test.id);
      violations.push(`Tes terlewat (${test.status}): ${test.id}`);
      continue;
    }
    violations.push(`Status tes tidak dikenal (${test.status}): ${test.id}`);
  }
  for (const file of report.files) {
    if (file.tests.length === 0) violations.push(`File tes kosong: ${file.file}`);
    if (file.status === "failed" && !file.tests.some((test) => test.status === "failed")) {
      violations.push(`File tes gagal tanpa hasil tes: ${file.file}`);
    }
  }
  const missing: string[] = [];
  for (const entry of entries) {
    if (!report.tests.some((test) => matchesExpected(entry, test))) {
      missing.push(entry.id);
      violations.push(`ID tes wajib hilang: ${entry.id}`);
    }
  }
  const expectedFileSet = new Set(expectedFiles);
  const reportFileSet = new Set(report.files.map((file) => file.file));
  for (const file of expectedFiles) {
    if (!reportFileSet.has(file)) violations.push(`File tes wajib tidak dijalankan: ${file}`);
  }
  for (const file of reportFileSet) {
    if (!expectedFileSet.has(file)) {
      violations.push(`File tes di luar cakupan suite: ${file}`);
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    missing,
    skipped,
    failed,
    duplicates: [...testIds.entries()]
      .filter(([, count]) => count > 1)
      .map(([id, count]) => ({ id, count })),
    summary: {
      ...report.summary,
      expectedTests: entries.length,
      expectedFiles: expectedFiles.length,
    },
  };
}

export function validateVitestReportFile(
  file: string,
  expectedInput: unknown,
  root = process.cwd(),
): VitestValidationResult {
  if (!existsSync(file)) {
    return {
      ok: false,
      violations: [`Laporan Vitest tidak ditemukan: ${file}`],
      missing: [],
      skipped: [],
      failed: [],
      duplicates: [],
      summary: {
        files: 0,
        total: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        expectedTests: 0,
        expectedFiles: 0,
      },
    };
  }
  const content = readFileSync(file, "utf8");
  if (content.trim().length === 0) {
    return {
      ok: false,
      violations: [`Laporan Vitest kosong: ${file}`],
      missing: [],
      skipped: [],
      failed: [],
      duplicates: [],
      summary: {
        files: 0,
        total: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        expectedTests: 0,
        expectedFiles: 0,
      },
    };
  }
  return validateVitestReport(parseVitestReport(content, root), expectedInput, root);
}

function main(): void {
  const [base, candidate] = process.argv.slice(2);
  if (!base || !candidate) {
    console.error("Pemakaian: node scripts/ci/test-inventory.ts <base-sha> <candidate-sha>");
    process.exit(1);
  }
  const report = compareTestInventory(process.cwd(), base, candidate);
  const summary = formatTestChanges(report);
  process.stdout.write(summary);
  if (report.hardViolations.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
