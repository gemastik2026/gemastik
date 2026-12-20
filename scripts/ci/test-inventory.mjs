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
  const seen = new Set();
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const token = match[0].replace(/\s+/g, " ").trim();
      const line = lineOf(content, match.index ?? 0);
      const key = `${file}:${line}:${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ kind, file, line, token });
    }
  }
  return found;
}

function isWordStart(char) {
  return /[A-Za-z_$]/.test(char);
}

function isWordPart(char) {
  return /[A-Za-z0-9_$]/.test(char);
}

function skipQuoted(source, start, quote) {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return source.length;
}

function skipTemplateExpression(source, start) {
  let depth = 1;
  let index = start;
  while (index < source.length && depth > 0) {
    const char = source[index];
    if (char === "'" || char === '"') {
      index = skipQuoted(source, index, char);
      continue;
    }
    if (char === "`") {
      index += 1;
      while (index < source.length) {
        const inner = source[index];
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

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let previous = null;
  const push = (token) => {
    tokens.push(token);
    previous = token;
  };
  const regexAllowed = () => {
    if (!previous) return true;
    if (previous.type === "string" || previous.type === "template" || previous.type === "number") {
      return false;
    }
    if (previous.type === "regex") return false;
    if (previous.type === "identifier") return REGEX_PREFIX_WORDS.has(previous.value);
    return previous.type === "punctuation" && REGEX_PREFIX_PUNCTUATION.has(previous.value);
  };
  while (index < source.length) {
    const char = source[index];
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
        const current = source[index];
        if (current === "\\") {
          const escaped = source[index + 1] ?? "";
          const replacements = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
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
        const current = source[index];
        if (current === "\\") {
          const escaped = source[index + 1] ?? "";
          const replacements = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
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
    if (char === "/" && regexAllowed() && previous?.value !== "<") {
      const start = index;
      index += 1;
      let inClass = false;
      while (index < source.length) {
        const current = source[index];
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
      while (index < source.length && /[A-Za-z]/.test(source[index])) index += 1;
      push({ type: "regex", value: source.slice(start, index), start });
      continue;
    }
    if (isWordStart(char)) {
      const start = index;
      index += 1;
      while (index < source.length && isWordPart(source[index])) index += 1;
      push({ type: "identifier", value: source.slice(start, index), start });
      continue;
    }
    if (/[0-9]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9A-Za-z_.]/.test(source[index])) {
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

function skipBalancedParentheses(tokens, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "punctuation") continue;
    if (token.value === "(") depth += 1;
    else if (token.value === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return tokens.length;
}

function parseDeclaration(tokens, start) {
  const base = tokens[start].value;
  let index = start + 1;
  const modifiers = [];
  while (
    tokens[index]?.type === "punctuation" &&
    tokens[index].value === "." &&
    tokens[index + 1]?.type === "identifier"
  ) {
    const modifier = tokens[index + 1].value;
    modifiers.push(modifier);
    index += 2;
    if (
      EXTRA_CALL_MODIFIERS.has(modifier) &&
      tokens[index]?.type === "punctuation" &&
      tokens[index].value === "("
    ) {
      index = skipBalancedParentheses(tokens, index);
    }
  }
  if (!(tokens[index]?.type === "punctuation" && tokens[index].value === "(")) return null;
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

export function extractTestEntries(content, file) {
  if (file.endsWith(".py")) {
    return [...content.matchAll(/^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm)].map(
      (match) => ({
        id: `${file}::${match[1]}`,
        file,
        path: [],
        title: match[1],
        dynamic: false,
      }),
    );
  }
  if (file.endsWith(".bats")) {
    return [...content.matchAll(/^\s*@test\s+["']([^"']+)["']/gm)].map((match) => ({
      id: `${file}::${match[1]}`,
      file,
      path: [],
      title: match[1],
      dynamic: false,
    }));
  }
  const tokens = tokenize(content);
  const entries = [];
  const braceScopes = [];
  let currentPath = [];
  let pendingDescribe = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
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

function duplicateEntries(entries) {
  const counts = new Map();
  for (const entry of entries) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id, count]) => ({ id, count }));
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
  const helpers = files.filter((file) => isSharedTestHelper(file));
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
  if (report.duplicates?.length > 0) {
    lines.push("");
    lines.push(`ID tes duplikat (${report.duplicates.length}):`);
    for (const item of report.duplicates) lines.push(`- \`${item.id}\` (${item.count}x)`);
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

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileGlob(pattern) {
  let source = "";
  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index];
    if (char === "{") {
      let depth = 0;
      let close = -1;
      for (let cursor = index; cursor < pattern.length; cursor += 1) {
        if (pattern[cursor] === "{") depth += 1;
        else if (pattern[cursor] === "}") {
          depth -= 1;
          if (depth === 0) {
            close = cursor;
            break;
          }
        }
      }
      if (close > index) {
        const alternatives = pattern.slice(index + 1, close).split(",");
        source += `(?:${alternatives.map(compileGlob).join("|")})`;
        index = close + 1;
        continue;
      }
    }
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 3;
        } else {
          source += ".*";
          index += 2;
        }
      } else {
        source += "[^/]*";
        index += 1;
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      index += 1;
      continue;
    }
    source += escapeRegExp(char);
    index += 1;
  }
  return source;
}

function globRegExp(pattern) {
  const normalized = pattern.replace(/^\.\//, "");
  return new RegExp(`^${compileGlob(normalized)}$`);
}

function stringArrayFromConfig(content, key) {
  const match = new RegExp(`${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`).exec(content);
  if (!match) return null;
  const values = [];
  for (const item of match[1].matchAll(/(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
    values.push(item[2].replace(/\\(["'`\\])/g, "$1"));
  }
  return values;
}

function configCandidates(workspace, scriptText) {
  const explicit = /--config(?:\s+|=)([^\s]+)/.exec(scriptText)?.[1];
  if (explicit) return [explicit];
  if (/test-platform-database\.mjs/.test(scriptText)) {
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

function vitestPositionals(scriptText) {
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
  const values = [];
  for (let index = start; index < parts.length; index += 1) {
    const item = parts[index];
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
  root,
  workspace,
  script,
  revision = "WORKTREE",
  inventory = null,
) {
  const manifestPath = path.join(root, workspace, "package.json");
  if (!existsSync(manifestPath)) {
    return { workspace, script, files: [], entries: [], inventory };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
  const scriptText = manifest.scripts?.[script];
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
  const resolvedConfig = configCandidates(workspace, scriptText)
    .map((candidate) => path.join(root, workspace, candidate))
    .find((candidate) => existsSync(candidate));
  let includes = ["**/*"];
  let excludes = [];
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

function normalizeReportFile(root, value) {
  if (typeof value !== "string" || value.length === 0) return "";
  const absolute = path.isAbsolute(value) ? value : path.resolve(root, value);
  return path.relative(root, absolute).split(path.sep).join("/");
}

export function parseVitestReport(input, root = process.cwd()) {
  let raw = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input.replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new Error(
        `Laporan Vitest bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.testResults)) {
    throw new Error("Laporan Vitest tidak memiliki testResults");
  }
  const files = [];
  const tests = [];
  for (const result of raw.testResults) {
    if (!result || typeof result !== "object") {
      throw new Error("Entri hasil tes Vitest tidak valid");
    }
    const file = normalizeReportFile(root, result.name);
    if (!file) throw new Error("Entri hasil tes Vitest tidak memiliki nama file");
    const assertions = Array.isArray(result.assertionResults) ? result.assertionResults : [];
    const fileTests = [];
    for (const assertion of assertions) {
      if (!assertion || typeof assertion !== "object") {
        throw new Error(`Hasil tes tidak valid pada ${file}`);
      }
      const title = typeof assertion.title === "string" ? assertion.title : "";
      let ancestors = Array.isArray(assertion.ancestorTitles)
        ? assertion.ancestorTitles.filter((item) => typeof item === "string")
        : null;
      if (ancestors === null) {
        const fullName = typeof assertion.fullName === "string" ? assertion.fullName : "";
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
      const status = typeof assertion.status === "string" ? assertion.status : "unknown";
      const test = {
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
      status: typeof result.status === "string" ? result.status : "unknown",
      tests: fileTests,
    });
  }
  const count = (status) => tests.filter((test) => test.status === status).length;
  return {
    success: raw.success === true,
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
}

function dynamicTitleRegExp(value) {
  let source = "";
  let index = 0;
  while (index < value.length) {
    const char = value[index];
    if (char === "\u0000") {
      source += ".*?";
      index += 1;
      continue;
    }
    if (char === "%" && /[sdifjo#]/.test(value[index + 1] ?? "")) {
      source += ".*?";
      index += 2;
      continue;
    }
    if (char === "$" && /[A-Za-z]/.test(value[index + 1] ?? "")) {
      source += ".*?";
      index += 1;
      while (index < value.length && /[A-Za-z0-9_.]/.test(value[index])) index += 1;
      continue;
    }
    source += escapeRegExp(char);
    index += 1;
  }
  return new RegExp(`^${source}$`);
}

function matchesExpected(entry, test) {
  if (test.file !== entry.file) return false;
  if (!entry.dynamic) {
    if (test.id === entry.id) return true;
    if (Array.isArray(entry.path) && entry.path.length === 0 && test.title === entry.title) {
      return true;
    }
    return false;
  }
  const pattern = dynamicTitleRegExp(entry.title);
  if (!pattern.test(test.title)) return false;
  if (!Array.isArray(entry.path) || entry.path.length === 0) return true;
  if (entry.path.length !== test.path.length) return false;
  return entry.path.every((item, index) => item === test.path[index]);
}

export function validateVitestReport(reportInput, expectedInput, root = process.cwd()) {
  const report =
    reportInput && typeof reportInput === "object" && Array.isArray(reportInput.tests)
      ? reportInput
      : parseVitestReport(reportInput, root);
  const entries = Array.isArray(expectedInput) ? expectedInput : (expectedInput?.entries ?? []);
  const expectedFiles = Array.isArray(expectedInput?.files)
    ? expectedInput.files
    : [...new Set(entries.map((entry) => entry.file))];
  const violations = [];
  if (report.success === false) violations.push("Laporan Vitest menandai kegagalan");
  if (expectedFiles.length === 0) {
    violations.push("Suite wajib kosong: tidak ada file tes pada cakupan");
  }
  if (entries.length === 0 && expectedFiles.length > 0) {
    violations.push("Suite wajib kosong: tidak ada ID tes wajib pada cakupan");
  }
  if (report.tests.length === 0) {
    violations.push("Suite wajib kosong: laporan Vitest tidak memiliki tes");
  }
  const expectedIds = new Map();
  for (const entry of entries) {
    expectedIds.set(entry.id, (expectedIds.get(entry.id) ?? 0) + 1);
  }
  for (const [id, count] of expectedIds) {
    if (count > 1) violations.push(`ID tes wajib duplikat: ${id} (${String(count)}x)`);
  }
  const testIds = new Map();
  for (const test of report.tests) {
    testIds.set(test.id, (testIds.get(test.id) ?? 0) + 1);
  }
  for (const [id, count] of testIds) {
    if (count > 1) violations.push(`ID tes duplikat: ${id} (${String(count)}x)`);
  }
  const skipped = [];
  const failed = [];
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
  const missing = [];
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

export function validateVitestReportFile(file, expectedInput, root = process.cwd()) {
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
