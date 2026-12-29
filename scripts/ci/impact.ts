import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const posix = path.posix;

export interface WorkspaceDefinition {
  id: string;
  label: string;
  packageName: string | null;
}

export const WORKSPACE_DEFINITIONS: WorkspaceDefinition[] = [
  { id: "packages/mcp-apps", label: "MCP Apps", packageName: "@gemastik/mcp-apps" },
  { id: "systems/platform/web", label: "Web Platform", packageName: "@gemastik/platform-web" },
  { id: "systems/platform/api", label: "API Platform", packageName: "@gemastik/platform-api" },
  { id: "systems/ppid/api", label: "API PPID", packageName: "@gemastik/ppid-api" },
  {
    id: "systems/ppid/mcp-server",
    label: "MCP PPID",
    packageName: "@gemastik/ppid-mcp-server",
  },
  { id: "systems/ppid/web", label: "Web PPID", packageName: "@gemastik/ppid-web" },
  { id: "systems/dukcapil/api", label: "API Dukcapil", packageName: "@gemastik/dukcapil-api" },
  {
    id: "systems/dukcapil/mcp-server",
    label: "MCP Dukcapil",
    packageName: "@gemastik/dukcapil-mcp-server",
  },
  { id: "systems/dpmptsp/api", label: "API DPMPTSP", packageName: "@gemastik/dpmptsp-api" },
  {
    id: "systems/dpmptsp/mcp-server",
    label: "MCP DPMPTSP",
    packageName: "@gemastik/dpmptsp-mcp-server",
  },
  { id: "systems/ai-plane", label: "AI Plane", packageName: null },
];

export const WORKSPACE_IDS: string[] = WORKSPACE_DEFINITIONS.map((item) => item.id);
const WORKSPACE_BY_NAME = new Map<string, string>(
  WORKSPACE_DEFINITIONS.filter(
    (item): item is WorkspaceDefinition & { packageName: string } => item.packageName !== null,
  ).map((item) => [item.packageName, item.id]),
);

const NODE_WORKSPACES = new Set(WORKSPACE_IDS.filter((id) => id !== "systems/ai-plane"));
const INTEGRATION_WORKSPACES = new Set([
  "systems/platform/api",
  "systems/ppid/api",
  "systems/dukcapil/api",
  "systems/dpmptsp/api",
]);
const SQLITE_INTEGRATION_WORKSPACES = new Set(["systems/dukcapil/api", "systems/dpmptsp/api"]);

const KNOWN_PREFIXES = [
  ".github/",
  "docs/",
  "scripts/",
  "contracts/",
  "packages/",
  "systems/",
  "assets/",
];
const KNOWN_ROOT_FILES = new Set([
  "README.md",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "package.json",
  "package-lock.json",
  "eslint.config.ts",
  "tsconfig.json",
  "tsconfig.base.json",
  "tsconfig.scripts.json",
  "tsconfig.tooling.json",
  "knip.json",
  "compose.yml",
  "compose.dev.yml",
  ".prettierrc.json",
  ".prettierignore",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  ".env.example",
  "linear.design.md",
  "ppid.design.md",
  ".sqlfluff",
  ".sqlfluffignore",
  ".hadolint.yaml",
  "ci.plan.md",
]);

const JS_OR_TS = /\.(?:[cm]?[jt]sx?)$/i;
const TS_FILES = /\.(?:[cm]?ts|tsx)$/i;
const DOC_FILES = /\.(?:md|mdx|markdown|mdown|mkd|mkdn|mkdown|mdwn|mdtxt|mdtext|rmd|qmd|txt)$/i;
const SQL_FILES = /\.sql$/i;
const PYTHON_FILES = /\.py[iw]?$/i;
const DOCKER_FILES = /(?:^|\/)(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/i;
const COMPOSE_FILES = /(?:^|\/)compose(?:\.[^/]+)?\.ya?ml$/i;
const LOCK_FILES =
  /(?:^|\/)(?:package-lock\.json|requirements.*\.(?:in|lock|txt)|models\.lock\.json|requirements-lock-generator\.lock)$/i;
const CONFIG_FILES =
  /(?:^|\/)(?:eslint\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|jsconfig[^/]*\.json|knip\.[cm]?[jt]s|\.prettierrc(?:\.json)?|\.prettierignore|ruff\.toml|\.sqlfluff|\.sqlfluffignore|\.hadolint\.yaml|pyproject\.toml|vitest\.config\.[cm]?[jt]s|vite\.config\.[cm]?[jt]s)$/i;
const TEST_FILE =
  /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|[^/]+_test\.py|test_[^/]+\.py|[^/]+\.bats)$/i;
const FIXTURE_DATA =
  /(?:^|\/)(?:fixtures?|__fixtures__|mocks?)\/.*\.(?:json|ya?ml|txt|md|csv|ndjson|jsonl|html|xml)$/i;
const SHARED_TEST_HELPER =
  /(?:^|\/)(?:tests?|test)\/(?:helpers?|setup|fixtures?\/[^/]+\.(?:[cm]?[jt]sx?|py)|mocks\/[^/]+\.(?:[cm]?[jt]sx?|py))(?:\/|$)/i;

interface GitTextOptions {
  encoding?: "utf8" | undefined;
  input?: string | undefined;
}

export function git(root: string, args: string[], options?: GitTextOptions): string;
export function git(
  root: string,
  args: string[],
  options: { encoding: "buffer"; input?: string | undefined },
): Buffer;
export function git(
  root: string,
  args: string[],
  options: GitTextOptions | { encoding: "buffer"; input?: string | undefined } = {},
): string | Buffer {
  if (options.encoding === "buffer") {
    return execFileSync("git", args, {
      cwd: root,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.input !== undefined ? { input: options.input } : {}),
    });
  }
  return execFileSync("git", args, {
    cwd: root,
    encoding: options.encoding ?? "utf8",
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    ...(options.input !== undefined ? { input: options.input } : {}),
  });
}

export function tryGit(root: string, args: string[], options: GitTextOptions = {}): string | null {
  try {
    return git(root, args, options);
  } catch {
    return null;
  }
}

export function resolveCommit(root: string, revision: string | undefined): string | null {
  if (!revision) return null;
  const result = tryGit(root, ["rev-parse", "--verify", revision + "^{commit}"]);
  return result ? result.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return isUnknownArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  path: string;
}

export function listTree(root: string, treeish: string): TreeEntry[] {
  const raw = git(root, ["ls-tree", "-r", "-z", "--full-tree", treeish], {
    encoding: "utf8",
  });
  return raw
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta = "", file = ""] = entry.split("\t");
      const [mode = "", type = "", sha = ""] = meta.split(" ");
      return { mode, type, sha, path: file };
    });
}

type FileCache = Map<string, string | null>;

export function readTreeFiles(
  root: string,
  treeish: string,
  paths: string[],
  cache: FileCache = new Map(),
): FileCache {
  const wanted = [...new Set(paths)].filter((file) => !cache.has(`${treeish}:${file}`));
  if (wanted.length === 0) return cache;
  const entries = new Map(listTree(root, treeish).map((entry) => [entry.path, entry]));
  const oids = wanted
    .map((file) => entries.get(file)?.sha)
    .filter((sha): sha is string => typeof sha === "string");
  const oidToFile = new Map<string, string>();
  for (const file of wanted) {
    const entry = entries.get(file);
    if (entry) oidToFile.set(entry.sha, file);
  }
  if (oids.length === 0) return cache;
  const raw = git(root, ["cat-file", "--batch"], {
    input: `${oids.join("\n")}\n`,
    encoding: "buffer",
  });
  let offset = 0;
  for (const oid of oids) {
    const newline = raw.indexOf(10, offset);
    if (newline < 0) break;
    const header = raw.subarray(offset, newline).toString("utf8");
    offset = newline + 1;
    const parts = header.split(" ");
    if (parts[1] === "missing") {
      offset += 0;
      continue;
    }
    const size = Number(parts[2]);
    const content = raw.subarray(offset, offset + size).toString("utf8");
    offset += size + 1;
    const file = oidToFile.get(oid);
    if (file) cache.set(`${treeish}:${file}`, content);
  }
  return cache;
}

export function readTreeFile(
  root: string,
  treeish: string,
  file: string,
  cache?: FileCache,
): string | null {
  const key = `${treeish}:${file}`;
  if (cache?.has(key)) return cache.get(key) ?? null;
  if (treeish === "WORKTREE") {
    const absolute = path.join(root, file);
    const value = existsSync(absolute) ? readFileSync(absolute, "utf8") : null;
    cache?.set(key, value);
    return value;
  }
  const result = tryGit(root, ["show", `${treeish}:${file}`]);
  cache?.set(key, result);
  return result;
}

export function readJsonAt(
  root: string,
  treeish: string,
  file: string,
  cache?: FileCache,
): unknown {
  const content = readTreeFile(root, treeish, file, cache);
  if (!content) return null;
  try {
    const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ""));
    return parsed;
  } catch {
    return null;
  }
}

export function fileOwner(file: string): string {
  for (const workspace of WORKSPACE_IDS) {
    if (file === workspace || file.startsWith(`${workspace}/`)) return workspace;
  }
  if (/^systems\/[^/]+\/contracts(?:\/|$)/.test(file)) {
    const system = file.split("/")[1] ?? "";
    return `contracts:${system}`;
  }
  if (file.startsWith("contracts/")) return "contracts";
  if (file.startsWith(".github/")) return "ci";
  if (file.startsWith("scripts/")) return "scripts";
  return "root";
}

function isKnownPath(file: string): boolean {
  if (KNOWN_ROOT_FILES.has(file)) return true;
  if (KNOWN_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (/^systems\/[^/]+\/[^/]+/.test(file)) return true;
  if (file.startsWith(".github/")) return true;
  if (/^[^/]+\.(?:md|json|ya?ml|[cm]?[jt]s|txt)$/.test(file)) return true;
  return false;
}

function normalizeRepoPath(value: string): string | null {
  const normalized = posix.normalize(value).replace(/^\.\//, "");
  if (normalized.startsWith("../") || normalized === "..") return null;
  return normalized;
}

interface ResolvedImport {
  paths: string[];
  unresolved: null;
}

function resolveRelative(fromFile: string, specifier: string): ResolvedImport | null {
  const base = posix.dirname(fromFile);
  const queryless = specifier.split("?")[0] ?? "";
  const clean = queryless.split("#")[0] ?? "";
  const joined = normalizeRepoPath(posix.join(base, clean));
  if (!joined) return null;
  const candidates = [
    joined,
    joined.replace(/\.js$/, ".ts"),
    joined.replace(/\.js$/, ".tsx"),
    joined.replace(/\.mjs$/, ".mts"),
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.mts`,
    `${joined}.js`,
    `${joined}.mjs`,
    `${joined}.json`,
    `${joined}/index.ts`,
    `${joined}/index.tsx`,
    `${joined}/index.js`,
    `${joined}/index.mjs`,
  ];
  return { paths: candidates, unresolved: null };
}

function resolveAlias(
  fromFile: string,
  specifier: string,
  workspaceRoots: Record<string, string>,
): ResolvedImport | null {
  for (const workspace of WORKSPACE_IDS) {
    if (!fromFile.startsWith(`${workspace}/`)) continue;
    const root = workspaceRoots[workspace] ?? workspace;
    if (specifier.startsWith("@/")) {
      const joined = normalizeRepoPath(posix.join(root, specifier.slice(2)));
      if (!joined) return null;
      const base = joined;
      return {
        paths: [
          base,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}.mts`,
          `${base}.js`,
          `${base}.mjs`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
          `${base}/index.js`,
        ],
        unresolved: null,
      };
    }
  }
  return null;
}

function extractImports(content: string): { imports: string[]; dynamicUnresolved: boolean } {
  const imports: string[] = [];
  let dynamicUnresolved = false;
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g,
    /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bfrom\s+["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    let match = pattern.exec(content);
    while (match) {
      const specifier = match[1];
      if (specifier) imports.push(specifier);
      match = pattern.exec(content);
    }
  }
  if (/(?:\bimport|\brequire)\s*\(\s*(?!["'`])/.test(content)) dynamicUnresolved = true;
  if (/\bimport\s*\(\s*`/.test(content) && !/\bimport\s*\(\s*`[^`$]*`/.test(content)) {
    dynamicUnresolved = true;
  }
  return { imports, dynamicUnresolved };
}

function extractPathStrings(content: string): string[] {
  const paths: string[] = [];
  const patterns = [
    /["'`]([^"'`\n]*?(?:contracts|fixtures)[^"'`\n]*?(?:\.json|\.ya?ml|\.ndjson|\.jsonl|\.txt|\.md))["'`]/g,
    /resolve\(([^)]*)\)/g,
  ];
  for (const pattern of patterns) {
    let match = pattern.exec(content);
    while (match) {
      const token = match[1] ?? "";
      if (token.includes("/") || token.includes(".")) {
        const quoted = [...token.matchAll(/["']([^"']+)["']/g)].map((item) => item[1] ?? "");
        if (quoted.length > 0) paths.push(...quoted);
        else if (!token.includes(",")) paths.push(token);
      }
      match = pattern.exec(content);
    }
  }
  return paths;
}

const CONTRACT_CONSUMERS: Record<string, string[]> = {
  contracts: [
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
  ],
  "contracts:ppid": [
    "systems/ppid/mcp-server",
    "systems/ppid/api",
    "systems/platform/api",
    "systems/platform/web",
  ],
  "contracts:dukcapil": [
    "systems/dukcapil/api",
    "systems/dukcapil/mcp-server",
    "systems/platform/api",
  ],
  "contracts:dpmptsp": [
    "systems/dpmptsp/api",
    "systems/dpmptsp/mcp-server",
    "systems/platform/api",
  ],
};

const EXPLICIT_CONSUMERS: Record<string, string[]> = {
  "packages/mcp-apps": [
    "systems/ppid/mcp-server",
    "systems/dukcapil/mcp-server",
    "systems/dpmptsp/mcp-server",
  ],
  "systems/platform/web": [],
  "systems/ppid/mcp-server": ["systems/ppid/api", "systems/platform/api", "systems/platform/web"],
  "systems/ppid/api": ["systems/ppid/web", "systems/ppid/mcp-server"],
  "systems/ppid/web": [],
  "systems/dukcapil/api": ["systems/dukcapil/mcp-server"],
  "systems/dpmptsp/api": ["systems/dpmptsp/mcp-server"],
  "systems/dukcapil/mcp-server": [],
  "systems/dpmptsp/mcp-server": [],
  "systems/platform/api": ["systems/platform/web"],
  "systems/ai-plane": [],
  scripts: [],
  ci: [],
  root: [],
};

export interface Graph {
  edges: Map<string, Set<string>>;
  dynamicUnresolved: boolean;
}

export function buildGraph({
  root,
  treeish,
  files,
  contents,
}: {
  root: string;
  treeish: string;
  files: string[];
  contents: FileCache;
}): Graph {
  const edges = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string): void => {
    if (!from || !to || from === to) return;
    const existing = edges.get(from);
    if (existing) existing.add(to);
    else edges.set(from, new Set([to]));
  };
  for (const workspace of WORKSPACE_IDS) {
    for (const consumer of EXPLICIT_CONSUMERS[workspace] ?? []) addEdge(workspace, consumer);
  }
  for (const [contract, consumers] of Object.entries(CONTRACT_CONSUMERS)) {
    for (const consumer of consumers) addEdge(contract, consumer);
  }
  const manifest = readJsonAt(root, treeish, "package.json", contents);
  const manifestRecord = isRecord(manifest) ? manifest : {};
  const workspaces = stringArray(manifestRecord["workspaces"]);
  const workspaceRoots: Record<string, string> = {};
  for (const workspace of workspaces) {
    workspaceRoots[fileOwner(workspace)] = workspace;
  }
  for (const workspace of WORKSPACE_IDS) {
    const pkg = workspaces.includes(workspace)
      ? readJsonAt(root, treeish, `${workspace}/package.json`, contents)
      : null;
    const pkgRecord = isRecord(pkg) ? pkg : {};
    const dependencyNames = new Set<string>();
    for (const key of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      const deps = pkgRecord[key];
      if (isRecord(deps)) {
        for (const dependency of Object.keys(deps)) dependencyNames.add(dependency);
      }
    }
    for (const dependency of dependencyNames) {
      const target = WORKSPACE_BY_NAME.get(dependency);
      if (target) addEdge(target, workspace);
    }
  }
  let dynamicUnresolved = false;
  const knownPaths = new Set(files);
  for (const file of files) {
    if (!JS_OR_TS.test(file)) continue;
    const content = readTreeFile(root, treeish, file, contents);
    if (!content) continue;
    const owner = fileOwner(file);
    const { imports, dynamicUnresolved: unresolved } = extractImports(content);
    if (unresolved && (WORKSPACE_IDS.includes(owner) || file.startsWith("scripts/ci/"))) {
      dynamicUnresolved = true;
    }
    for (const specifier of imports) {
      let targetOwner: string | null = null;
      let resolved: ResolvedImport | null = null;
      if (specifier.startsWith(".")) {
        resolved = resolveRelative(file, specifier);
      } else if (specifier.startsWith("@/")) {
        resolved = resolveAlias(file, specifier, workspaceRoots);
      } else {
        const packageRoot = specifier.startsWith("@")
          ? specifier.split("/").slice(0, 2).join("/")
          : (specifier.split("/")[0] ?? "");
        const target = WORKSPACE_BY_NAME.get(packageRoot);
        if (target) targetOwner = target;
      }
      if (resolved) {
        const existing = resolved.paths.find((candidate) => knownPaths.has(candidate));
        if (existing) {
          targetOwner = fileOwner(existing);
        } else if (resolved.paths.some((candidate) => candidate.startsWith("contracts/"))) {
          const first = resolved.paths[0];
          if (first) targetOwner = fileOwner(first);
        } else if (TEST_FILE.test(file)) {
          const firstKnownPrefix = resolved.paths.find((candidate) =>
            WORKSPACE_IDS.some((workspace) => candidate.startsWith(`${workspace}/`)),
          );
          if (firstKnownPrefix) targetOwner = fileOwner(firstKnownPrefix);
        }
      }
      if (targetOwner) addEdge(targetOwner, owner);
    }
    if (TEST_FILE.test(file)) {
      const pathStrings = extractPathStrings(content);
      for (const rawPath of pathStrings) {
        if (!rawPath.includes("/")) continue;
        const baseDir = posix.dirname(file);
        const candidate = normalizeRepoPath(posix.join(baseDir, rawPath));
        if (!candidate) continue;
        const possible = [candidate, candidate.replace(/\.js$/, ".ts")];
        const hit = possible.find((item) => knownPaths.has(item));
        if (hit) addEdge(fileOwner(hit), owner);
      }
      if (/(?:\.\.\/)+systems\//.test(content) || /(?:\.\.\/)+packages\//.test(content)) {
        for (const match of content.matchAll(/(?:\.\.\/)+((?:systems|packages)\/[\w./-]+)/g)) {
          const matched = match[1] ?? "";
          const candidate = normalizeRepoPath(matched);
          if (!candidate) continue;
          const workspace = WORKSPACE_IDS.find((id) => candidate.startsWith(id));
          if (workspace) addEdge(workspace, owner);
        }
      }
    }
  }
  return { edges, dynamicUnresolved };
}

export function transitiveConsumers(graph: Graph, seeds: Iterable<string>): Set<string> {
  const visited = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of graph.edges.get(current) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return visited;
}

export interface FileChange {
  status: string | undefined;
  file: string;
}

export function diffFiles(root: string, baseTree: string, headTree: string): FileChange[] {
  const raw = git(root, ["diff", "--no-renames", "--name-status", "-z", baseTree, headTree, "--"]);
  const parts = raw.split("\0").filter((item) => item.length > 0);
  const changes: FileChange[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const status = parts[index];
    const file = parts[index + 1];
    if (!status || !file) continue;
    changes.push({ status: status.at(0), file });
  }
  return changes;
}

export interface SuiteSet {
  unit: string[];
  integration: string[];
  live: string[];
}

function detectSuites(root: string, treeish: string, workspaces: string[]): SuiteSet {
  const unit: string[] = [];
  const integration: string[] = [];
  const live: string[] = [];
  const files = listTree(root, treeish).map((entry) => entry.path);
  for (const workspace of workspaces) {
    const workspaceFiles = files.filter(
      (file) => file.startsWith(`${workspace}/`) && TEST_FILE.test(file),
    );
    if (workspace === "systems/ai-plane") {
      const nonLive = workspaceFiles.filter(
        (file) =>
          !file.startsWith(`${workspace}/tests/acceptance/`) &&
          !file.startsWith(`${workspace}/tests/load/`),
      );
      const liveFiles = workspaceFiles.filter(
        (file) =>
          file.startsWith(`${workspace}/tests/acceptance/`) ||
          file.startsWith(`${workspace}/tests/load/`),
      );
      if (nonLive.length > 0) unit.push(`${workspace}:pytest`);
      if (workspaceFiles.some((file) => file.startsWith(`${workspace}/tests/integration/`))) {
        integration.push(`${workspace}:pytest-integration`);
      }
      if (liveFiles.length > 0) live.push(`${workspace}:pytest-live`);
      if (workspaceFiles.some((file) => file.endsWith(".bats"))) {
        unit.push(`${workspace}:bats`);
      }
      continue;
    }
    if (!workspaceFiles.some((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))) continue;
    if (workspace === "systems/ppid/api") {
      integration.push(`${workspace}:vitest-integration`);
      continue;
    }
    if (workspace === "systems/ppid/mcp-server") {
      const real = workspaceFiles.filter((file) =>
        file.startsWith(`${workspace}/tests/integration/`),
      );
      const reference = workspaceFiles.filter((file) =>
        file.startsWith(`${workspace}/tests/fixtures/`),
      );
      const fast = workspaceFiles.filter(
        (file) =>
          !file.startsWith(`${workspace}/tests/integration/`) &&
          !file.startsWith(`${workspace}/tests/fixtures/`),
      );
      if (fast.length > 0) unit.push(`${workspace}:vitest-unit`);
      if (reference.length > 0) integration.push(`${workspace}:vitest-reference-fixtures`);
      if (real.length > 0) live.push(`${workspace}:vitest-live`);
      continue;
    }
    const integrationFiles = workspaceFiles.filter(
      (file) =>
        /(?:^|\/)integration\/|(?:^|\/)integration\.test\./.test(file) ||
        (INTEGRATION_WORKSPACES.has(workspace) && !file.includes("/test/unit/")),
    );
    if (SQLITE_INTEGRATION_WORKSPACES.has(workspace)) {
      const sqliteIntegration = workspaceFiles.filter((file) =>
        /(?:^|\/)integration(?:\.test|\.)/.test(file),
      );
      const unitFiles = workspaceFiles.filter(
        (file) => !/(?:^|\/)integration(?:\.test|\.)/.test(file),
      );
      if (unitFiles.length > 0) unit.push(`${workspace}:vitest-unit`);
      if (sqliteIntegration.length > 0) integration.push(`${workspace}:sqlite-integration`);
      continue;
    }
    if (workspace === "systems/platform/api") {
      const unitFiles = workspaceFiles.filter((file) => file.includes("/test/unit/"));
      const integrationFiles2 = workspaceFiles.filter((file) =>
        file.includes("/test/integration/"),
      );
      if (unitFiles.length > 0) unit.push(`${workspace}:vitest-unit`);
      if (integrationFiles2.length > 0) integration.push(`${workspace}:postgres-integration`);
      continue;
    }
    if (integrationFiles.length > 0) {
      const unitFiles = workspaceFiles.filter((file) => !integrationFiles.includes(file));
      if (unitFiles.length > 0) unit.push(`${workspace}:vitest-unit`);
      integration.push(`${workspace}:vitest-integration`);
    } else {
      unit.push(`${workspace}:vitest-unit`);
    }
  }
  return { unit, integration, live };
}

export interface FileClassification {
  path: string;
  status: string | undefined;
  markdown: boolean;
  code: boolean;
  python: boolean;
  sql: boolean;
  docker: boolean;
  compose: boolean;
  lock: boolean;
  lockfile: boolean;
  workflow: boolean;
  codeowners: boolean;
  config: boolean;
  test: boolean;
  fixtureData: boolean;
  sharedTestHelper: boolean;
  unknown: boolean;
  globalConfig: boolean;
}

function classifyChanged(path: string, status: string | undefined): FileClassification {
  return {
    path,
    status,
    markdown: DOC_FILES.test(path),
    code: JS_OR_TS.test(path) || TS_FILES.test(path),
    python: PYTHON_FILES.test(path),
    sql: SQL_FILES.test(path),
    docker: DOCKER_FILES.test(path),
    compose: COMPOSE_FILES.test(path),
    lock: LOCK_FILES.test(path) || path === "package-lock.json",
    lockfile: path === "package-lock.json",
    workflow: path.startsWith(".github/workflows/"),
    codeowners: path === ".github/CODEOWNERS",
    config: CONFIG_FILES.test(path),
    test: TEST_FILE.test(path),
    fixtureData: FIXTURE_DATA.test(path),
    sharedTestHelper: SHARED_TEST_HELPER.test(path),
    unknown: !isKnownPath(path),
    globalConfig:
      path.startsWith(".github/workflows/") ||
      path === ".github/CODEOWNERS" ||
      path === "package.json" ||
      path === "package-lock.json" ||
      path === "compose.yml" ||
      path === "compose.dev.yml" ||
      path === "eslint.config.ts" ||
      path === "tsconfig.json" ||
      path === "tsconfig.base.json" ||
      path === "tsconfig.scripts.json" ||
      path === "tsconfig.tooling.json" ||
      path === "knip.json" ||
      path === "scripts/ci/impact.ts" ||
      path === "scripts/quality-protected-paths.ts" ||
      path === "scripts/verify-quality-policy.ts" ||
      path === "scripts/verify-trusted-quality.ts" ||
      CONFIG_FILES.test(path),
  };
}

export interface ImpactFlags {
  markdownOnly: boolean;
  code: boolean;
  python: boolean;
  sql: boolean;
  docker: boolean;
  compose: boolean;
  lock: boolean;
  config?: boolean | undefined;
  formatter: boolean;
  prettier: boolean;
  comments: boolean;
  policy: boolean;
  generatedUi: boolean;
  fullCoverage: boolean;
  docsOnly: boolean;
}

export interface JobSets {
  fast: string[];
  pr: string[];
  main: string[];
}

export interface ImpactResult {
  mode: string;
  base: string | null;
  head: string | null;
  compareBaseTree: string | null;
  compareHeadTree: string | null;
  valid: boolean;
  fullCoverage: boolean;
  fallbackReasons: string[];
  files: FileClassification[];
  changes: FileChange[];
  workspaces: string[];
  seeds: string[];
  suites: SuiteSet;
  flags: ImpactFlags;
  jobs: JobSets;
}

function nodeSuites(suites: string[], workspaces: string[]): string[] {
  return suites.filter((suite) => {
    const workspace = suite.split(":")[0] ?? "";
    return NODE_WORKSPACES.has(workspace) && workspaces.includes(workspace);
  });
}

function jobsForFast(result: ImpactResult): string[] {
  const jobs = new Set<string>(["changes"]);
  const { workspaces, flags } = result;
  if (flags.python || result.fullCoverage || workspaces.includes("systems/ai-plane")) {
    jobs.add("python-lint");
    jobs.add("python-format");
    jobs.add("python-typecheck");
    jobs.add("policy");
  }
  if (workspaces.length === 0) {
    if (flags.markdownOnly) {
      jobs.add("docs");
      jobs.add("format");
    }
    return [...jobs];
  }
  const nodeWorkspaces = workspaces.filter((workspace) => NODE_WORKSPACES.has(workspace));
  if (nodeWorkspaces.length > 0 || flags.code) jobs.add("lint");
  if (nodeWorkspaces.length > 0) jobs.add("typecheck");
  if (workspaces.some((id) => id === "packages/mcp-apps") || flags.generatedUi) {
    jobs.add("generated-ui");
  }
  if (flags.comments || flags.policy) jobs.add("policy");
  if (flags.prettier) jobs.add("format");
  const unitSuites = nodeSuites(result.suites.unit, workspaces);
  if (flags.sql) jobs.add("sql-lint");
  if (flags.docker) jobs.add("docker-lint");
  if (unitSuites.length > 0 && !result.fullCoverage) jobs.add("unit-tests");
  if (result.fullCoverage) {
    jobs.add("unit-tests");
    jobs.add("lint");
    jobs.add("typecheck");
    jobs.add("format");
  }
  return [...jobs];
}

function jobsForPr(result: ImpactResult): string[] {
  const jobs = new Set<string>(["changes", "policy-config", "knip"]);
  const { workspaces, flags } = result;
  const nodeWorkspaces = workspaces.filter((workspace) => NODE_WORKSPACES.has(workspace));
  const aiPlane = workspaces.includes("systems/ai-plane");
  if (flags.markdownOnly && !result.fullCoverage) {
    jobs.add("docs");
    jobs.add("format");
    jobs.add("policy");
    return [...jobs];
  }
  jobs.add("policy");
  if (flags.generatedUi || workspaces.includes("packages/mcp-apps")) jobs.add("generated-ui");
  if (nodeWorkspaces.length > 0 || flags.code || result.fullCoverage) {
    jobs.add("lint");
    jobs.add("typecheck");
    jobs.add("ts-no-any");
    jobs.add("format");
  }
  if (
    flags.code ||
    flags.config ||
    flags.lock ||
    flags.fullCoverage ||
    nodeWorkspaces.length > 0 ||
    result.fullCoverage
  ) {
    jobs.add("ts-coverage");
  }
  if (
    nodeSuites(result.suites.unit, workspaces).length > 0 &&
    !(flags.markdownOnly && !result.fullCoverage)
  ) {
    jobs.add("unit-tests");
  }
  if (nodeSuites(result.suites.integration, workspaces).length > 0) {
    jobs.add("integration-tests");
  }
  if (aiPlane || flags.python || flags.fullCoverage) jobs.add("ai-plane");
  if (flags.sql || aiPlane || result.fullCoverage) jobs.add("sql-lint");
  if (flags.docker || flags.compose || result.fullCoverage) {
    jobs.add("docker-lint");
    jobs.add("build-definition");
  }
  if (
    workspaces.some((id) => id.startsWith("systems/dukcapil")) ||
    workspaces.some((id) => id.startsWith("systems/dpmptsp")) ||
    workspaces.some((id) => id.startsWith("systems/ppid")) ||
    result.fullCoverage
  ) {
    jobs.add("contract-checks");
  }
  if (flags.fullCoverage) {
    jobs.add("unit-tests");
    jobs.add("integration-tests");
    jobs.add("ai-plane");
    jobs.add("sql-lint");
    jobs.add("docker-lint");
    jobs.add("build-definition");
    jobs.add("contract-checks");
  }
  return [...jobs];
}

function jobsForMain(): string[] {
  return [
    "changes",
    "policy",
    "generated-ui",
    "docs",
    "contract-checks",
    "lint",
    "typecheck",
    "ts-no-any",
    "ts-coverage",
    "knip",
    "format",
    "unit-tests",
    "integration-tests",
    "ai-plane",
    "sql-lint",
    "docker-lint",
    "build-definition",
  ];
}

export interface AnalyzeImpactOptions {
  root?: string | undefined;
  mode?: string | undefined;
  base?: string | undefined;
  head?: string | undefined;
  compare?: string | undefined;
  skipGraph?: boolean | undefined;
  forceFull?: boolean | undefined;
}

export function analyzeImpact({
  root = process.cwd(),
  mode = "pr",
  base,
  head = "HEAD",
  compare = "auto",
  skipGraph = false,
  forceFull = false,
}: AnalyzeImpactOptions = {}): ImpactResult {
  const fallbackReasons: string[] = [];
  let baseCommit: string | null = null;
  let headCommit: string | null = null;
  let compareBaseTree: string | null = null;
  let compareHeadTree: string | null = null;
  let changes: FileChange[] = [];
  if (mode === "main") {
    headCommit = resolveCommit(root, head);
    if (!headCommit) fallbackReasons.push("HEAD main tidak dapat dibaca");
    const parent = headCommit ? resolveCommit(root, `${headCommit}^`) : null;
    if (parent && headCommit) {
      compareBaseTree = parent;
      compareHeadTree = headCommit;
      changes = diffFiles(root, parent, headCommit);
    } else {
      if (headCommit) compareHeadTree = headCommit;
      changes = [];
    }
  } else {
    if (mode === "fast" && !base) {
      const mergeBase = tryGit(root, ["merge-base", "origin/staging", head]);
      if (!mergeBase) {
        fallbackReasons.push("merge-base dengan origin/staging tidak tersedia");
      } else {
        baseCommit = mergeBase.trim();
      }
    } else {
      baseCommit = resolveCommit(root, base);
      if (!baseCommit) fallbackReasons.push("SHA base tidak tersedia atau tidak valid");
    }
    headCommit = resolveCommit(root, head);
    if (!headCommit) fallbackReasons.push("HEAD kandidat tidak dapat dibaca");
    if (baseCommit && headCommit && !fallbackReasons.some((item) => item.includes("merge-base"))) {
      if (mode === "pr" && compare !== "direct") {
        compareBaseTree = baseCommit;
        const mergeTree = tryGit(root, ["merge-tree", "--write-tree", baseCommit, headCommit]);
        if (!mergeTree) {
          fallbackReasons.push("tree hasil merge tidak dapat dibentuk");
          compareHeadTree = headCommit;
        } else {
          const mergedTree = mergeTree.split(/\s/)[0]?.trim() ?? "";
          if (!mergedTree) {
            fallbackReasons.push("tree hasil merge tidak valid");
            compareHeadTree = headCommit;
          } else {
            compareHeadTree = mergedTree;
            const check = tryGit(root, ["rev-parse", "--verify", compareHeadTree + "^{tree}"]);
            if (!check) {
              fallbackReasons.push("tree hasil merge tidak valid");
              compareHeadTree = headCommit;
            }
          }
        }
      } else {
        compareBaseTree = baseCommit;
        compareHeadTree = headCommit;
      }
    }
    if (baseCommit && compareBaseTree && compareHeadTree) {
      const diff = tryGit(root, [
        "diff",
        "--no-renames",
        "--name-status",
        "-z",
        compareBaseTree,
        compareHeadTree,
        "--",
      ]);
      if (diff === null) {
        fallbackReasons.push("diff kandidat tidak valid");
      } else {
        const parts = diff.split("\0").filter((item) => item.length > 0);
        for (let index = 0; index < parts.length; index += 2) {
          const status = parts[index];
          const file = parts[index + 1];
          if (!status || !file) {
            fallbackReasons.push("format diff tidak valid");
            break;
          }
          changes.push({ status: status.at(0), file });
        }
      }
    }
  }
  const fileClassifications = changes.map((item) => classifyChanged(item.file, item.status));
  if (forceFull) fallbackReasons.push("aktivasi CI wajib memeriksa seluruh repositori");
  let fullCoverage = fallbackReasons.length > 0 || mode === "main";
  if (changes.some((item) => classifyChanged(item.file, item.status).unknown)) {
    fullCoverage = true;
    fallbackReasons.push("path baru atau tidak dikenal");
  }
  if (changes.some((item) => classifyChanged(item.file, item.status).globalConfig)) {
    fullCoverage = true;
    fallbackReasons.push("konfigurasi global atau kontrol CI berubah");
  }
  if (
    changes.some(
      (item) =>
        classifyChanged(item.file, item.status).lockfile ||
        item.file === "package.json" ||
        item.file === "compose.yml",
    )
  ) {
    fullCoverage = true;
    fallbackReasons.push("manifest atau lock root berubah");
  }
  let graph: Graph = { edges: new Map(), dynamicUnresolved: false };
  const changedSeeds: string[] = [];
  if (!skipGraph && baseCommit && compareBaseTree && compareHeadTree) {
    try {
      const baseFiles = listTree(root, compareBaseTree).map((entry) => entry.path);
      const headFiles = listTree(root, compareHeadTree).map((entry) => entry.path);
      const contents: FileCache = new Map();
      const relevant = new Set(
        [...baseFiles, ...headFiles].filter(
          (file) =>
            file === "package.json" || file.endsWith("/package.json") || JS_OR_TS.test(file),
        ),
      );
      readTreeFiles(root, compareBaseTree, [...relevant], contents);
      readTreeFiles(root, compareHeadTree, [...relevant], contents);
      const baseGraph = buildGraph({
        root,
        treeish: compareBaseTree,
        files: baseFiles,
        contents,
      });
      const headGraph = buildGraph({
        root,
        treeish: compareHeadTree,
        files: headFiles,
        contents,
      });
      const mergedEdges = new Map<string, Set<string>>();
      for (const edgeSet of [baseGraph.edges, headGraph.edges]) {
        for (const [from, toSet] of edgeSet) {
          const existing = mergedEdges.get(from);
          if (existing) {
            for (const to of toSet) existing.add(to);
          } else {
            mergedEdges.set(from, new Set(toSet));
          }
        }
      }
      graph = {
        edges: mergedEdges,
        dynamicUnresolved: baseGraph.dynamicUnresolved || headGraph.dynamicUnresolved,
      };
      if (graph.dynamicUnresolved) {
        fullCoverage = true;
        fallbackReasons.push("dependensi dinamis tidak terpetakan");
      }
    } catch (error) {
      fullCoverage = true;
      const message = error instanceof Error ? error.message : String(error);
      fallbackReasons.push(`graf tidak dapat dibangun: ${message}`);
    }
  }
  const seeds = new Set<string>();
  for (const item of changes) {
    const classifier = classifyChanged(item.file, item.status);
    if (classifier.unknown || classifier.globalConfig) continue;
    if (classifier.markdown) {
      if (!item.file.startsWith("docs/") && item.file.startsWith("systems/")) {
        const owner = fileOwner(item.file);
        if (WORKSPACE_IDS.includes(owner)) seeds.add(owner);
      }
      continue;
    }
    const owner = fileOwner(item.file);
    if (owner) {
      seeds.add(owner);
      changedSeeds.push(owner);
    }
  }
  const selected = new Set<string>();
  if (fullCoverage) {
    for (const workspace of WORKSPACE_IDS) selected.add(workspace);
  } else {
    for (const node of transitiveConsumers(graph, seeds)) {
      if (WORKSPACE_IDS.includes(node)) selected.add(node);
    }
    for (const seed of seeds) {
      if (WORKSPACE_IDS.includes(seed)) selected.add(seed);
      if (seed === "scripts" || seed === "contracts") {
        for (const workspace of WORKSPACE_IDS) selected.add(workspace);
      }
    }
  }
  if (mode === "pr" && baseCommit && headCommit && compareBaseTree !== baseCommit) {
    const prDiff = tryGit(root, [
      "diff",
      "--no-renames",
      "--name-status",
      "-z",
      baseCommit,
      headCommit,
      "--",
    ]);
    if (prDiff) {
      const parts = prDiff.split("\0").filter((item) => item.length > 0);
      for (let index = 0; index < parts.length; index += 2) {
        const file = parts[index + 1];
        if (!file) continue;
        const c = classifyChanged(file, parts[index]?.at(0) ?? "M");
        if (c.unknown || c.globalConfig || c.lockfile || file === "package.json") {
          fullCoverage = true;
          if (!fallbackReasons.includes("perubahan PR memicu cakupan penuh")) {
            fallbackReasons.push("perubahan PR memicu cakupan penuh");
          }
        }
      }
    }
  }
  if (fullCoverage) {
    for (const workspace of WORKSPACE_IDS) selected.add(workspace);
  }
  const workspaces = [...selected].sort();
  const existsHead = compareHeadTree;
  let suites: SuiteSet = { unit: [], integration: [], live: [] };
  if (existsHead) {
    try {
      suites = detectSuites(root, existsHead, workspaces);
    } catch {
      if (!fullCoverage) fallbackReasons.push("daftar suite tidak dapat dibuat");
      suites = { unit: [], integration: [], live: [] };
    }
  }
  if (workspaces.length > 0 && suites.unit.length === 0 && suites.integration.length === 0) {
    if (mode !== "fast" && !changes.some((item) => DOC_FILES.test(item.file))) {
      fullCoverage = true;
      fallbackReasons.push("suite wajib tidak ditemukan");
    }
  }
  const flags: ImpactFlags = {
    markdownOnly:
      fileClassifications.length > 0 && fileClassifications.every((item) => item.markdown),
    code: fileClassifications.some((item) => item.code),
    python: fileClassifications.some((item) => item.python),
    sql: fileClassifications.some((item) => item.sql),
    docker: fileClassifications.some((item) => item.docker),
    compose: fileClassifications.some((item) => item.compose),
    lock: fileClassifications.some((item) => item.lock),
    formatter:
      fileClassifications.some((item) => item.code || item.markdown) ||
      fileClassifications.some((item) => item.config),
    prettier: true,
    comments: true,
    policy: true,
    generatedUi:
      fileClassifications.some((item) => item.path.startsWith("packages/mcp-apps/")) ||
      fileClassifications.some((item) => item.path.startsWith("systems/platform/web/")) ||
      fileClassifications.some((item) => item.path.startsWith("systems/ppid/mcp-server/")) ||
      fileClassifications.some((item) => item.path.startsWith("systems/dukcapil/mcp-server/")) ||
      fileClassifications.some((item) => item.path.startsWith("systems/dpmptsp/mcp-server/")),
    fullCoverage,
    docsOnly:
      fileClassifications.length > 0 &&
      fileClassifications.every((item) => item.markdown) &&
      !fullCoverage,
  };
  const result: ImpactResult = {
    mode,
    base: baseCommit,
    head: headCommit,
    compareBaseTree,
    compareHeadTree,
    valid: fallbackReasons.length === 0 && workspaces.length > 0 ? true : fullCoverage,
    fullCoverage,
    fallbackReasons: [...new Set(fallbackReasons)],
    files: fileClassifications,
    changes,
    workspaces,
    seeds: [...new Set(changedSeeds)],
    suites,
    flags,
    jobs: { fast: [], pr: [], main: [] },
  };
  if (mode === "fast") result.jobs.fast = jobsForFast(result);
  if (mode === "pr" || mode === "main") result.jobs.pr = jobsForPr(result);
  result.jobs.main = jobsForMain();
  return result;
}

export interface CompactSelection {
  mode: string;
  base: string | null;
  head: string | null;
  valid: boolean;
  fullCoverage: boolean;
  fallbackReasons: string[];
  workspaces: string[];
  suites: SuiteSet;
  jobs: JobSets;
  flags: ImpactFlags;
  files: string[];
}

export function compactSelection(result: ImpactResult): CompactSelection {
  return {
    mode: result.mode,
    base: result.base,
    head: result.head,
    valid: result.valid,
    fullCoverage: result.fullCoverage,
    fallbackReasons: result.fallbackReasons,
    workspaces: result.workspaces,
    suites: result.suites,
    jobs: result.jobs,
    flags: result.flags,
    files: result.files.map((item) => item.path),
  };
}

export function formatSummary(result: ImpactResult): string {
  const lines: string[] = [];
  lines.push("## Dampak perubahan CI");
  lines.push("");
  lines.push(`Mode: \`${result.mode}\``);
  lines.push(`Base: \`${result.base ?? "tidak tersedia"}\``);
  lines.push(`Head: \`${result.head ?? "tidak tersedia"}\``);
  lines.push(`Cakupan penuh: \`${String(result.fullCoverage)}\``);
  if (result.fallbackReasons.length > 0) {
    lines.push("");
    lines.push("Alasan cakupan penuh:");
    for (const reason of result.fallbackReasons) lines.push(`- ${reason}`);
  }
  lines.push("");
  lines.push(
    `Workspace terpilih (${String(result.workspaces.length)}): ${result.workspaces.join(", ") || "-"}`,
  );
  lines.push("");
  lines.push("File berubah:");
  if (result.files.length === 0) lines.push("- tidak ada");
  for (const item of result.files) {
    lines.push(`- \`${String(item.status)}\` \`${item.path}\` (${fileOwner(item.path)})`);
  }
  lines.push("");
  lines.push("Suite:");
  lines.push(`- unit: ${result.suites.unit.join(", ") || "-"}`);
  lines.push(`- integrasi: ${result.suites.integration.join(", ") || "-"}`);
  lines.push(`- live (tidak dijalankan CI): ${result.suites.live.join(", ") || "-"}`);
  for (const mode of ["fast", "pr", "main"] as const) {
    lines.push("");
    lines.push(`Job ${mode}: ${result.jobs[mode].join(", ") || "-"}`);
  }
  lines.push("");
  return lines.join("\n");
}

interface CliOptions {
  mode: string;
  compare: string;
  base?: string | undefined;
  head?: string | undefined;
  json?: boolean | undefined;
  summary?: boolean | undefined;
  githubSummary?: boolean | undefined;
  githubOutput?: boolean | undefined;
  selector?: string | undefined;
  help?: boolean | undefined;
  forceFull?: boolean | undefined;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { mode: "pr", compare: "auto" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--force-full") options.forceFull = true;
    else if (arg === "--mode") options.mode = argv[++index] ?? "";
    else if (arg === "--base") options.base = argv[++index];
    else if (arg === "--head") options.head = argv[++index];
    else if (arg === "--compare") options.compare = argv[++index] ?? "";
    else if (arg === "--json") options.json = true;
    else if (arg === "--summary") options.summary = true;
    else if (arg === "--github-summary") options.githubSummary = true;
    else if (arg === "--github-output") options.githubOutput = true;
    else if (arg === "--selector") options.selector = argv[++index];
    else if (arg === "--help") options.help = true;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  return options;
}

function jobsForMode(jobs: JobSets, mode: string): string[] {
  if (mode === "fast") return jobs.fast;
  if (mode === "pr") return jobs.pr;
  if (mode === "main") return jobs.main;
  return [];
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      "Pemakaian: node scripts/ci/impact.ts [--mode fast|pr|main] [--base SHA] [--head SHA] [--compare auto|direct] [--json] [--github-summary]",
    );
    return;
  }
  if (!["fast", "pr", "main"].includes(options.mode)) {
    throw new Error("Mode harus fast, pr, atau main");
  }
  const result = analyzeImpact({
    root: process.cwd(),
    mode: options.mode,
    base: options.base,
    head: options.head ?? "HEAD",
    compare: options.compare,
    forceFull: options.forceFull,
  });
  if (result.jobs.pr.length === 0 && options.mode === "pr") {
    console.error("Daftar job tidak dapat dibuat");
    process.exit(1);
  }
  const selection = {
    ...compactSelection(result),
    base: options.base ?? result.base,
    head: options.head ?? result.head,
  };
  const selector = options.selector;
  if (selector) {
    const fs = await import("node:fs");
    fs.writeFileSync(selector, JSON.stringify(selection));
  }
  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  const summary = formatSummary(result);
  process.stdout.write(`${summary}\n`);
  if (options.githubSummary || process.env["GITHUB_STEP_SUMMARY"]) {
    const target = process.env["GITHUB_STEP_SUMMARY"];
    if (target) {
      const fs = await import("node:fs");
      fs.appendFileSync(target, `${summary}\n`);
    }
  }
  if (options.githubOutput) {
    const fs = await import("node:fs");
    const target = process.env["GITHUB_OUTPUT"];
    if (target) {
      const line = JSON.stringify(selection);
      const activeJobs = jobsForMode(selection.jobs, selection.mode);
      fs.appendFileSync(target, `selection<<__CI_SELECTION__\n${line}\n__CI_SELECTION__\n`);
      fs.appendFileSync(
        target,
        `selection_json=${JSON.stringify(selection)}\nworkspaces=${JSON.stringify(selection.workspaces)}\nsuites=${JSON.stringify(selection.suites)}\njobs=${JSON.stringify(activeJobs)}\nfiles=${JSON.stringify(selection.files)}\n`,
      );
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
