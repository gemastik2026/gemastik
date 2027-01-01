import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { resolveLocalHostLayout, validateInstallationId, type HostLayout } from "./host-layout.ts";
import {
  ACCEPTANCE_REPOSITORY,
  REPOSITORY,
  REPOSITORY_ID,
  appendJournalEntry,
  assertNoSecrets,
  loadLaptopInventoryCopy,
  readJournal,
  saveLaptopInventoryCopy,
  validateInstallationInventory,
  type InstallationAsset,
  type InstallationInventory,
  type InventoryConsumers,
  type InventoryOwnership,
  type InventoryScope,
} from "./installation-inventory.ts";
import {
  computeTotals,
  readArchivedSnapshot,
  snapshotToJson,
  sortScopeReports,
  writeInventoryReport,
  type InventoryChange,
  type InventorySnapshot,
  type RemainingWorkItem,
  type ScopeReport,
} from "./inventory-report.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  pathInside,
  randomToken,
  sha256Text,
  stableDigest,
} from "./util.ts";

export type DecommissionScope = InventoryScope;

export const ALL_SCOPES: readonly DecommissionScope[] = [
  "server",
  "system",
  "docker",
  "ai-plane",
  "laptop",
  "github",
];
const PLAN_TTL_MS = 24 * 60 * 60 * 1000;
const PLAN_SCHEMA_VERSION = 1;
const PLAN_KIND = "gemastik-decommission-plan";
const LEGACY_UNIT_NAMES = [
  "gemastik-ephemeral-egress.service",
  "gemastik-ephemeral-result.service",
  "gemastik-jit.slice",
] as const;

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(
    command: string,
    args: readonly string[],
    options?: { stdin?: string | undefined; env?: NodeJS.ProcessEnv | undefined },
  ): Promise<CommandResult>;
}

export interface RemoteTransport {
  execute(host: string, script: string): Promise<CommandResult>;
}

export interface ProbeRequest {
  scopes: DecommissionScope[];
  now: string;
}

export interface RemoteLayoutPaths {
  home: string;
  installRoot: string;
  bin: string;
  releases: string;
  current: string;
  config: string;
  secrets: string;
  secretsNightly: string;
  secretsPreview: string;
  secretsTls: string;
  state: string;
  runs: string;
  images: string;
  cache: string;
  logs: string;
  backups: string;
  systemdUser: string;
  runtimeRoot: string;
  installationFile: string;
  hostLockFile: string;
  maintenanceFile?: string | null | undefined;
  queueFile: string;
  laptopTls: string;
}

export type ObservationEntryType = "file" | "directory" | "symlink" | "other";

export interface ObservedEntry {
  path: string;
  type: ObservationEntryType;
  sizeBytes: number;
  target: string | null;
  root: string;
  isMount: boolean;
}

export interface ObservedUnit {
  name: string;
  path: string | null;
  active: boolean;
}

export interface ObservedProcess {
  pid: number;
  name: string;
  user: string;
  command: string;
}

export interface ObservedVm {
  name: string;
  pid: number | null;
  path: string | null;
}

export interface ObservedLegacy {
  id: string;
  kind: "path" | "unit" | "account" | "network";
  path: string;
  exists: boolean;
  sizeBytes: number;
  owner: string;
  detail: string;
}

export interface ObservedDockerObject {
  id: string;
  name: string;
  labels: Record<string, string>;
  sizeBytes: number;
  inUseByOther: boolean;
}

export interface ObservedAiPlaneObject {
  id: string;
  path: string;
  labels: Record<string, string>;
  sizeBytes: number;
  inUseByOther: boolean;
}

export interface ActiveSlotState {
  locked: boolean;
  lockOwner: string | null;
  lockRunKey?: string | null | undefined;
  lockExpiresAt?: string | null | undefined;
  lockMaintenance?: boolean | undefined;
  activeSessions: string[];
}

export interface RemoteObservation {
  hostname: string;
  uid: number;
  user: string;
  home: string;
  runtimeDir: string;
  layout: RemoteLayoutPaths;
  installationFilePresent: boolean;
  installation: unknown;
  installationError: string | null;
  entries: ObservedEntry[];
  systemdUnits: ObservedUnit[];
  runtimeEntries: ObservedEntry[];
  processes: ObservedProcess[];
  vms: ObservedVm[];
  legacy: ObservedLegacy[];
  docker: {
    containers: ObservedDockerObject[];
    images: ObservedDockerObject[];
    volumes: ObservedDockerObject[];
    networks: ObservedDockerObject[];
  };
  aiPlane: ObservedAiPlaneObject[];
  activeSlot: ActiveSlotState;
  errors: string[];
}

export interface RemoteApplyAction {
  id: string;
  kind: string;
  target: string;
  owner: string;
}

export interface RemoteMaintenanceRequest {
  action: "acquire" | "renew" | "verify" | "release";
  installationId: string;
  planDigest: string;
  owner: string;
  runKey: string;
  token: string;
  ttlMs: number;
}

export interface RemoteApplyRequest {
  installationId: string;
  repository: string;
  actions: RemoteApplyAction[];
  maintenance?: RemoteMaintenanceRequest | undefined;
  cacheRoot?: string | undefined;
}

export interface RemoteApplyResult {
  results: Array<{
    id: string;
    status: "ok" | "noop" | "failed";
    changed: boolean;
    error?: string | undefined;
  }>;
  maintenance?: { ok: boolean; error?: string | undefined } | undefined;
}

export interface DecommissionHost {
  probe(request: ProbeRequest): Promise<RemoteObservation>;
  apply(request: RemoteApplyRequest): Promise<RemoteApplyResult>;
}

export interface DecommissionAction {
  id: string;
  kind: string;
  target: string;
  owner: string;
  reason: string;
  estimatedBytes: number;
  dependencies: string[];
  requiresAdmin: boolean;
  requiresAuth: boolean;
  excluded: boolean;
  scope: DecommissionScope;
  assetId: string | null;
  ownership: InventoryOwnership | null;
}

export interface DecommissionExclusion {
  id: string;
  kind: string;
  target: string;
  owner: string;
  ownership: InventoryOwnership;
  reason: string;
  requiresAdmin: boolean;
  scope: DecommissionScope;
}

export interface DecommissionPlan {
  schemaVersion: 1;
  kind: typeof PLAN_KIND;
  installationId: string;
  host: string;
  hostname?: string | undefined;
  repository: typeof REPOSITORY;
  repositoryId: typeof REPOSITORY_ID;
  account: { uid: number; user: string };
  scopes: DecommissionScope[];
  createdAt: string;
  expiresAt: string;
  snapshotDigest: string;
  inventoryDigest: string;
  actions: DecommissionAction[];
  exclusions: DecommissionExclusion[];
}

export interface ScopeCollection {
  scope: DecommissionScope;
  status: "complete" | "incomplete";
  reason: string | null;
  assets: InstallationAsset[];
}

export interface CollectedState {
  hostAlias: string;
  installationId: string;
  hostIdentity: { hostname: string; uid: number; user: string };
  releaseSha: string;
  inventory: InstallationInventory | null;
  inventorySource: "server" | "laptop" | "missing";
  scopes: ScopeCollection[];
  activeSlot: ActiveSlotState;
  observation: RemoteObservation | null;
  observationError: string | null;
  now: string;
  snapshot: InventorySnapshot;
}

export interface CollectOptions {
  host: string;
  scopes: readonly DecommissionScope[];
  layout: HostLayout;
  hostImpl: DecommissionHost;
  runner: CommandRunner;
  now: () => Date;
  installationId?: string | undefined;
  baselineAssets?: readonly InstallationAsset[] | undefined;
  allowRemovedServer?: boolean | undefined;
  repoRoot?: string | undefined;
}

export interface ApplyOptions {
  plan: DecommissionPlan;
  confirm: string;
  confirmGithub?: string | undefined;
  confirmPersistentData?: string | undefined;
  host: string;
  layout: HostLayout;
  hostImpl: DecommissionHost;
  runner: CommandRunner;
  now: () => Date;
  repoRoot?: string | undefined;
}

export interface ApplyResult {
  ok: boolean;
  installationId: string;
  planDigest: string;
  journalFile: string;
  executed: Array<{
    actionId: string;
    kind: string;
    target: string;
    status: "ok" | "noop" | "failed";
    changed: boolean;
    error?: string | undefined;
  }>;
  skippedNoop: string[];
  failed: string[];
  mutations: number;
  journalMutations: number;
}

export interface VerifyOptions {
  plan: DecommissionPlan;
  layout: HostLayout;
  hostImpl: DecommissionHost;
  runner: CommandRunner;
  now: () => Date;
  repoRoot?: string | undefined;
}

export interface VerifyResult {
  exitCode: 0 | 1 | 2;
  status: "clean" | "failed" | "incomplete";
  installationId: string;
  host: string;
  scopes: Array<{
    scope: DecommissionScope;
    status: "clean" | "failed" | "incomplete";
    initialObjects: number;
    removedObjects: number;
    remainingObjects: number;
    recoveredBytes: number;
    reason: string | null;
  }>;
  summary: {
    initialObjects: number;
    removedObjects: number;
    remainingObjects: number;
    recoveredBytes: number;
    journalMutations: number;
  };
  exclusions: Array<{
    name: string;
    location: string;
    owner: string;
    ownership: InventoryOwnership;
    reason: string;
  }>;
  residue: Array<{
    scope: DecommissionScope;
    assetId: string | null;
    name: string;
    location: string;
    ownership: InventoryOwnership;
  }>;
  incomplete: Array<{ scope: DecommissionScope; reason: string }>;
}

export interface RunCliDeps {
  hostImpl?: DecommissionHost | undefined;
  transport?: RemoteTransport | undefined;
  runner?: CommandRunner | undefined;
  layout?: HostLayout | undefined;
  now?: (() => Date) | undefined;
  stdout?: ((text: string) => void) | undefined;
  stderr?: ((text: string) => void) | undefined;
  repoRoot?: string | undefined;
  cwd?: string | undefined;
}

export interface ParsedCliArgs {
  command: "inventory" | "plan" | "apply" | "verify";
  host: string;
  scopes: DecommissionScope[];
  reportDir: string | null;
  out: string | null;
  planPath: string | null;
  confirm: string | null;
  confirmGithub?: string | undefined;
  confirmPersistentData?: string | undefined;
  json: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nowIso(now: () => Date): string {
  return now().toISOString();
}

function compareAssets(left: InstallationAsset, right: InstallationAsset): number {
  const scopeDiff = ALL_SCOPES.indexOf(left.scope) - ALL_SCOPES.indexOf(right.scope);
  if (scopeDiff !== 0) return scopeDiff;
  return left.id.localeCompare(right.id);
}

function normalizeActionKey(kind: string, target: string): string {
  return `${kind}\u0000${target}`;
}

function actionIdFor(kind: string, target: string): string {
  return `act-${sha256Text(`${kind}\u0000${target}`).slice(0, 16)}`;
}

function isSensitivePlanKey(key: string): boolean {
  return /^(command|commands|shell|script|argv|cmd|exec|bash|powershell)$/i.test(key);
}

function isDecommissionScope(value: unknown): value is DecommissionScope {
  return typeof value === "string" && ALL_SCOPES.some((scope) => scope === value);
}

export function expandScopes(input: string | readonly string[] | undefined): DecommissionScope[] {
  const raw = input === undefined ? ["all"] : typeof input === "string" ? input.split(",") : input;
  const scopes = new Set<DecommissionScope>();
  for (const item of raw) {
    const value = item.trim().toLowerCase();
    if (value.length === 0) continue;
    if (value === "all") {
      for (const scope of ALL_SCOPES) scopes.add(scope);
      continue;
    }
    if (!isDecommissionScope(value)) {
      throw new Error(`Scope tidak dikenal: ${value}`);
    }
    scopes.add(value);
  }
  if (scopes.size === 0) throw new Error("Minimal satu scope diperlukan");
  return ALL_SCOPES.filter((scope) => scopes.has(scope));
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: ParsedCliArgs["command"] = "inventory";
  let commandSeen = false;
  let host = "ai-server";
  let scopeText: string | undefined;
  let reportDir: string | null = null;
  let out: string | null = null;
  let planPath: string | null = null;
  let confirm: string | null = null;
  let confirmGithub: string | undefined;
  let confirmPersistentData: string | undefined;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg.startsWith("--")) {
      const next = argv[index + 1];
      const needValue = (): string => {
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Flag ${arg} membutuhkan nilai`);
        }
        index += 1;
        return next;
      };
      switch (arg) {
        case "--host":
          host = needValue();
          break;
        case "--scope":
          scopeText = needValue();
          break;
        case "--report-dir":
          reportDir = needValue();
          break;
        case "--out":
          out = needValue();
          break;
        case "--plan":
          planPath = needValue();
          break;
        case "--confirm":
          confirm = needValue();
          break;
        case "--confirm-github":
          confirmGithub = needValue();
          break;
        case "--confirm-persistent-data":
          confirmPersistentData = needValue();
          break;
        case "--json":
          json = true;
          break;
        default:
          throw new Error(`Flag tidak dikenal: ${arg}`);
      }
      continue;
    }
    if (!commandSeen) {
      if (arg !== "inventory" && arg !== "plan" && arg !== "apply" && arg !== "verify") {
        throw new Error(`Subperintah tidak dikenal: ${arg}`);
      }
      command = arg;
      commandSeen = true;
      continue;
    }
    throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  return {
    command,
    host,
    scopes: expandScopes(scopeText),
    reportDir,
    out,
    planPath,
    confirm,
    ...(confirmGithub !== undefined ? { confirmGithub } : {}),
    ...(confirmPersistentData !== undefined ? { confirmPersistentData } : {}),
    json,
  };
}

export function validateHostAlias(host: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(host)) {
    throw new Error("Alias host tidak valid");
  }
  return host;
}

function createDefaultCommandRunner(): CommandRunner {
  return {
    run(command, args, options = {}) {
      return new Promise<CommandResult>((resolve, reject) => {
        const child = spawn(command, [...args], {
          env: options.env ?? process.env,
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error) => {
          reject(error);
        });
        child.on("close", (code) => {
          resolve({ code: code ?? 1, stdout, stderr });
        });
        if (options.stdin !== undefined) child.stdin.end(options.stdin);
        else child.stdin.end();
      });
    },
  };
}

function createDefaultTransport(): RemoteTransport {
  const runner = createDefaultCommandRunner();
  return {
    execute(host, script) {
      const safeHost = validateHostAlias(host);
      return runner.run(
        "ssh",
        [
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=15",
          "-o",
          "ServerAliveInterval=30",
          "-o",
          "ServerAliveCountMax=3",
          safeHost,
          "python3",
          "-",
        ],
        { stdin: script },
      );
    },
  };
}

export function wrapPythonScript(body: string, payload: unknown): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return [
    "import base64, json",
    `_PAYLOAD = json.loads(base64.b64decode("${encoded}").decode("utf-8"))`,
    body,
    "",
  ].join("\n");
}

function isRemoteObservationValue(value: unknown): value is RemoteObservation {
  if (!isRecord(value)) return false;
  if (
    typeof value["hostname"] !== "string" ||
    typeof value["uid"] !== "number" ||
    typeof value["user"] !== "string" ||
    typeof value["home"] !== "string" ||
    typeof value["runtimeDir"] !== "string" ||
    typeof value["installationFilePresent"] !== "boolean" ||
    !isRecord(value["layout"]) ||
    !isUnknownArray(value["entries"]) ||
    !isUnknownArray(value["systemdUnits"]) ||
    !isUnknownArray(value["runtimeEntries"]) ||
    !isUnknownArray(value["processes"]) ||
    !isUnknownArray(value["vms"]) ||
    !isUnknownArray(value["legacy"]) ||
    !isRecord(value["docker"]) ||
    !isUnknownArray(value["aiPlane"]) ||
    !isRecord(value["activeSlot"]) ||
    !isUnknownArray(value["errors"])
  ) {
    return false;
  }
  return true;
}

function isRemoteApplyResultValue(value: unknown): value is RemoteApplyResult {
  if (!isRecord(value) || !isUnknownArray(value["results"])) return false;
  const maintenance = value["maintenance"];
  if (maintenance !== undefined) {
    if (!isRecord(maintenance) || typeof maintenance["ok"] !== "boolean") return false;
    if (maintenance["error"] !== undefined && typeof maintenance["error"] !== "string") {
      return false;
    }
  }
  return value["results"].every((item: unknown) => {
    if (!isRecord(item)) return false;
    const status = item["status"];
    return (
      typeof item["id"] === "string" &&
      (status === "ok" || status === "noop" || status === "failed") &&
      typeof item["changed"] === "boolean" &&
      (item["error"] === undefined || typeof item["error"] === "string")
    );
  });
}

function parseJsonOutput<T>(
  result: CommandResult,
  label: string,
  isValid: (value: unknown) => value is T,
): T {
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 400);
    throw new Error(`${label} gagal (kode ${String(result.code)}): ${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`${label} mengembalikan JSON tidak valid: ${errorMessage(error)}`);
  }
  if (!isValid(parsed)) {
    throw new Error(`${label} mengembalikan JSON tidak valid`);
  }
  return parsed;
}

const PYTHON_PROBE_BODY = String.raw`
import os, sys, pwd, posixpath, stat as statmod, shutil, socket, subprocess, sqlite3, time

SCOPE_LIST = _PAYLOAD.get("scopes", [])
NOW = _PAYLOAD.get("now", "")

def safe_name(value):
    return value.replace("\0", "")

try:
    uid = os.getuid()
    user = pwd.getpwuid(uid).pw_name
    home = pwd.getpwuid(uid).pw_dir
except Exception:
    uid = 0
    user = os.environ.get("USER", "unknown")
    home = os.environ.get("HOME", "/")

runtime_dir = os.environ.get("XDG_RUNTIME_DIR") or ("/run/user/%d" % uid)
config_home = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
install_root = os.path.join(home, ".gemastik")
state_dir = os.path.join(install_root, "state")
systemd_user = os.path.join(config_home, "systemd", "user")
runtime_root = os.path.join(runtime_dir, "gemastik")
probe_errors = []

def normalize_cache_candidate(value):
    if not isinstance(value, str) or not value:
        return None
    if "\0" in value or "\n" in value or "\r" in value:
        return None
    if not value.startswith("/") or ".." in value.split("/"):
        return None
    normalized = posixpath.normpath(value)
    if normalized in ("/", home, install_root, state_dir):
        return None
    for forbidden in ("/etc", "/proc", "/sys", "/dev", "/srv/production"):
        if normalized == forbidden or normalized.startswith(forbidden + "/"):
            return None
    if normalized.startswith("/mnt/model-storage"):
        parts = normalized.split("/")
        if len(parts) != 5 or parts[2] != "model-storage" or not parts[3].startswith("gemastik-") or parts[4] != "cache":
            return None
        try:
            if int(parts[3].split("-", 1)[1]) != uid:
                return None
        except Exception:
            return None
    return normalized

installation_file = os.path.join(state_dir, "installation.json")
installation = None
installation_error = None
installation_present = os.path.lexists(installation_file)
if installation_present:
    try:
        with open(installation_file, "r", encoding="utf-8") as handle:
            installation = json.load(handle)
    except Exception as exc:
        installation_error = str(exc)

cache_candidates = set()
if isinstance(installation, dict) and isinstance(installation.get("assets"), list):
    for asset in installation.get("assets"):
        if not isinstance(asset, dict) or asset.get("scope") != "server":
            continue
        if asset.get("kind") == "cache-root" or (asset.get("kind") == "directory" and asset.get("name") == "cache"):
            candidate = normalize_cache_candidate(asset.get("location"))
            if candidate is not None:
                cache_candidates.add(candidate)
config_dir = os.path.join(install_root, "config")
for config_name in ("broker.json", "preview-launcher.json", "preview-supervisor.json"):
    config_path = os.path.join(config_dir, config_name)
    if not os.path.isfile(config_path):
        continue
    try:
        with open(config_path, "r", encoding="utf-8") as handle:
            config_record = json.load(handle)
    except Exception:
        continue
    if not isinstance(config_record, dict):
        continue
    config_roots = set()
    for key in ("cacheRoot", "buildCacheRoot"):
        if key in config_record and config_record.get(key) is not None:
            candidate = normalize_cache_candidate(config_record.get(key))
            if candidate is None:
                probe_errors.append("cacheRoot tidak aman pada %s" % config_name)
            else:
                config_roots.add(candidate)
    if len(config_roots) > 1:
        probe_errors.append("cacheRoot bertentangan pada %s" % config_name)
    cache_candidates.update(config_roots)
default_cache_root = os.path.join(install_root, "cache")
if len(cache_candidates) > 1:
    probe_errors.append("Lebih dari satu root cache aktif terdaftar: " + ", ".join(sorted(cache_candidates)))
cache_root = default_cache_root if default_cache_root in cache_candidates or not cache_candidates else sorted(cache_candidates)[0]

layout = {
    "home": home,
    "installRoot": install_root,
    "bin": os.path.join(install_root, "bin"),
    "releases": os.path.join(install_root, "releases"),
    "current": os.path.join(install_root, "current"),
    "config": os.path.join(install_root, "config"),
    "secrets": os.path.join(install_root, "secrets"),
    "secretsNightly": os.path.join(install_root, "secrets", "nightly"),
    "secretsPreview": os.path.join(install_root, "secrets", "preview"),
    "secretsTls": os.path.join(install_root, "secrets", "tls"),
    "state": state_dir,
    "runs": os.path.join(install_root, "runs"),
    "images": os.path.join(install_root, "images"),
    "cache": cache_root,
    "logs": os.path.join(install_root, "logs"),
    "backups": os.path.join(install_root, "backups"),
    "systemdUser": systemd_user,
    "runtimeRoot": runtime_root,
    "installationFile": installation_file,
    "hostLockFile": os.path.join(state_dir, "host.lock"),
    "maintenanceFile": os.path.join(state_dir, "maintenance.json"),
    "queueFile": os.path.join(state_dir, "preview", "queue.sqlite3"),
    "laptopTls": os.path.join(home, ".gemastik-preview", "tls"),
}

def entry_type(mode):
    if statmod.S_ISLNK(mode): return "symlink"
    if statmod.S_ISDIR(mode): return "directory"
    if statmod.S_ISREG(mode): return "file"
    return "other"

def scan_entries(root, max_entries=10000):
    out = []
    if not os.path.lexists(root): return out
    count = 0
    def walk(current, depth):
        nonlocal count
        if count >= max_entries: return
        try:
            entries = sorted(os.listdir(current))
        except Exception:
            return
        for name in entries:
            if count >= max_entries: break
            full = os.path.join(current, name)
            try:
                st = os.lstat(full)
            except Exception:
                continue
            kind = entry_type(st.st_mode)
            target = None
            if kind == "symlink":
                try: target = os.readlink(full)
                except Exception: target = None
            is_mount = False
            try:
                if kind == "directory":
                    parent = os.lstat(os.path.dirname(full))
                    is_mount = os.path.ismount(full) or (st.st_dev != parent.st_dev)
            except Exception:
                is_mount = False
            size = st.st_size if kind in ("file", "symlink") else 0
            out.append({"path": full, "type": kind, "sizeBytes": int(size), "target": target, "root": root, "isMount": bool(is_mount)})
            count += 1
            if kind == "directory" and depth < 8 and not is_mount:
                releases_root = os.path.join(install_root, "releases") + os.sep
                if full.startswith(releases_root):
                    continue
                walk(full, depth + 1)
    try:
        st = os.lstat(root)
        root_kind = entry_type(st.st_mode)
        out.append({"path": root, "type": root_kind, "sizeBytes": int(st.st_size if root_kind == "file" else 0), "target": None, "root": root, "isMount": False})
        count += 1
        if root_kind == "directory":
            walk(root, 0)
    except Exception:
        pass
    return out

def tree_size(path_value, cap_entries=100000):
    if not os.path.lexists(path_value): return 0
    try:
        st = os.lstat(path_value)
    except Exception:
        return 0
    if not statmod.S_ISDIR(st.st_mode):
        return int(st.st_size)
    total = 0
    seen = 0
    for base, dirs, files in os.walk(path_value, followlinks=False):
        for name in files:
            seen += 1
            if seen > cap_entries: return total
            try:
                total += int(os.lstat(os.path.join(base, name)).st_size)
            except Exception:
                pass
        for name in dirs:
            seen += 1
            if seen > cap_entries: return total
    return total

entries = []
scan_roots = [install_root]
if not (cache_root == install_root or cache_root.startswith(install_root.rstrip("/") + "/")):
    scan_roots.append(cache_root)
for root in scan_roots:
    entries.extend(scan_entries(root))
# hanya entri unit gemastik-* pada direktori systemd user
systemd_entries = []
if os.path.isdir(systemd_user):
    for name in sorted(os.listdir(systemd_user)):
        if not name.startswith("gemastik-"):
            continue
        full = os.path.join(systemd_user, name)
        try:
            st = os.lstat(full)
        except Exception:
            continue
        kind = entry_type(st.st_mode)
        target = None
        if kind == "symlink":
            try: target = os.readlink(full)
            except Exception: target = None
        systemd_entries.append({"path": full, "type": kind, "sizeBytes": int(st.st_size), "target": target, "root": systemd_user, "isMount": False})
systemd_units = []
for item in systemd_entries:
    base = os.path.basename(item["path"])
    if base.endswith(".service") or base.endswith(".socket") or base.endswith(".timer"):
        active = False
        try:
            r = subprocess.run(["systemctl", "--user", "is-active", "--quiet", base], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
            active = (r.returncode == 0)
        except Exception:
            active = False
        systemd_units.append({"name": base, "path": item["path"], "active": active})
# symlink enable di default.target.wants juga dipindai sebagai entri server
wants_dir = os.path.join(systemd_user, "default.target.wants")
if os.path.isdir(wants_dir):
    for name in sorted(os.listdir(wants_dir)):
        if not name.startswith("gemastik-"):
            continue
        full = os.path.join(wants_dir, name)
        try:
            st = os.lstat(full)
        except Exception:
            continue
        kind = entry_type(st.st_mode)
        target = None
        if kind == "symlink":
            try: target = os.readlink(full)
            except Exception: target = None
        entries.append({"path": full, "type": kind, "sizeBytes": int(st.st_size), "target": target, "root": systemd_user, "isMount": False})

runtime_entries = scan_entries(runtime_root, 1000)

processes = []
vms = []
try:
    for name in os.listdir("/proc"):
        if not name.isdigit(): continue
        pid = int(name)
        try:
            with open("/proc/%s/cmdline" % name, "rb") as handle:
                cmdline = handle.read().replace(b"\0", b" ").decode("utf-8", "replace").strip()
            if not cmdline: continue
            if "gemastik" not in cmdline and install_root not in cmdline and cache_root not in cmdline: continue
            proc_user = user
            try:
                st = os.stat("/proc/%s" % name)
                if st.st_uid != uid:
                    try: proc_user = pwd.getpwuid(st.st_uid).pw_name
                    except Exception: proc_user = str(st.st_uid)
            except Exception:
                pass
            proc_name = cmdline.split(" ")[0][:200]
            processes.append({"pid": pid, "name": proc_name, "user": proc_user, "command": cmdline[:400]})
            if "qemu" in cmdline.lower() or "gemastik-preview" in cmdline:
                vms.append({"name": os.path.basename(proc_name) + "-%d" % pid, "pid": pid, "path": None})
        except Exception:
            continue
except Exception:
    pass

legacy = []
LEGACY_PATHS = ["/opt/gemastik-ephemeral", "/etc/gemastik-ephemeral", "/etc/sudoers.d/gemastik-sv", "/var/lib/gemastik-ephemeral", "/srv/ephemeral-staging", "/run/gemastik-ephemeral", "/var/lib/gemastik-runtime", "/mnt/model-storage/ci-cache", "/var/tmp/gemastik-build", "/tmp/gemastik-inspect-mnt", "/tmp/gemastik-relays"]
for p in LEGACY_PATHS:
    exists = os.path.lexists(p)
    legacy.append({"id": "legacy:" + p, "kind": "path", "path": p, "exists": bool(exists), "sizeBytes": tree_size(p) if exists else 0, "owner": "administrator", "detail": "Lokasi lama bagian 6; baca-saja"})
for unit in ["gemastik-ephemeral-egress.service", "gemastik-ephemeral-result.service", "gemastik-jit.slice"]:
    path_unit = os.path.join("/etc/systemd/system", unit)
    exists = os.path.lexists(path_unit)
    legacy.append({"id": "legacy:unit:" + unit, "kind": "unit", "path": path_unit, "exists": bool(exists), "sizeBytes": 0, "owner": "administrator", "detail": "Unit sistem lama bagian 6; baca-saja"})
for acct in [("gemastik-sv", 1006), ("gemastik-rt", 1007)]:
    found = False
    try:
        pw = pwd.getpwnam(acct[0])
        found = pw.pw_uid == acct[1]
    except Exception:
        found = False
    legacy.append({"id": "legacy:account:" + acct[0], "kind": "account", "path": "account:%s" % acct[0], "exists": bool(found), "sizeBytes": 0, "owner": "administrator", "detail": "Akun layanan lama UID %d; baca-saja" % acct[1]})
legacy.append({"id": "legacy:network:gemjittap0", "kind": "network", "path": "/sys/class/net/gemjittap0", "exists": bool(os.path.lexists("/sys/class/net/gemjittap0")), "sizeBytes": 0, "owner": "administrator", "detail": "TAP dan aturan egress lama bagian 6; baca-saja"})

docker_info = {"containers": [], "images": [], "volumes": [], "networks": []}
def run_cmd(args, timeout=20):
    try:
        r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        if r.returncode != 0:
            return None
        return r.stdout.decode("utf-8", "replace")
    except Exception:
        return None

if shutil.which("docker"):
    repo = "gemastik2026/gemastik"
    def belongs(labels):
        return isinstance(labels, dict) and (labels.get("gemastik.repository") == repo or bool(labels.get("gemastik.installationId")) or (labels.get("com.docker.compose.project") and "gemastik" in str(labels.get("com.docker.compose.project"))))
    raw_containers = run_cmd(["docker", "ps", "-aq", "--no-trunc"])
    container_mounts = []
    if raw_containers is not None:
        for cid in [c.strip() for c in raw_containers.splitlines() if c.strip()]:
            data = run_cmd(["docker", "inspect", cid])
            if data is None: continue
            try:
                parsed = json.loads(data)
            except Exception:
                continue
            if not parsed: continue
            info = parsed[0]
            labels = (info.get("Config") or {}).get("Labels") or {}
            cname = str(info.get("Name", "")).lstrip("/")
            if belongs(labels):
                size = 0
                try: size = int(info.get("SizeRw") or 0)
                except Exception: size = 0
                docker_info["containers"].append({"id": info.get("Id", cid), "name": cname, "labels": labels, "sizeBytes": size, "inUseByOther": False})
            for mount in info.get("Mounts") or []:
                if mount.get("Type") == "volume" and mount.get("Name"):
                    container_mounts.append((mount.get("Name"), cid, belongs(labels)))
    raw_volumes = run_cmd(["docker", "volume", "ls", "-q"])
    if raw_volumes is not None:
        for name in [v.strip() for v in raw_volumes.splitlines() if v.strip()]:
            data = run_cmd(["docker", "volume", "inspect", name])
            if data is None: continue
            try:
                parsed = json.loads(data)
            except Exception:
                continue
            if not parsed: continue
            info = parsed[0]
            labels = info.get("Labels") or {}
            if not belongs(labels): continue
            users = [c for (v, c, ours) in container_mounts if v == name and not ours]
            docker_info["volumes"].append({"id": name, "name": name, "labels": labels, "sizeBytes": 0, "inUseByOther": len(users) > 0})
    raw_networks = run_cmd(["docker", "network", "ls", "-q"])
    if raw_networks is not None:
        for nid in [n.strip() for n in raw_networks.splitlines() if n.strip()]:
            data = run_cmd(["docker", "network", "inspect", nid])
            if data is None: continue
            try:
                parsed = json.loads(data)
            except Exception:
                continue
            if not parsed: continue
            info = parsed[0]
            labels = info.get("Labels") or {}
            if not belongs(labels): continue
            docker_info["networks"].append({"id": info.get("Id", nid), "name": info.get("Name", nid), "labels": labels, "sizeBytes": 0, "inUseByOther": False})
    raw_images = run_cmd(["docker", "images", "-q", "--no-trunc"])
    if raw_images is not None:
        seen = set()
        for iid in [i.strip() for i in raw_images.splitlines() if i.strip()]:
            if iid in seen: continue
            seen.add(iid)
            data = run_cmd(["docker", "image", "inspect", iid])
            if data is None: continue
            try:
                parsed = json.loads(data)
            except Exception:
                continue
            if not parsed: continue
            info = parsed[0]
            labels = (info.get("Config") or {}).get("Labels") or {}
            if not belongs(labels): continue
            size = 0
            try: size = int(info.get("Size") or 0)
            except Exception: size = 0
            docker_info["images"].append({"id": info.get("Id", iid), "name": (info.get("RepoTags") or [info.get("Id", iid)])[0], "labels": labels, "sizeBytes": size, "inUseByOther": False})

ai_plane = []
for volume in docker_info["volumes"]:
    if volume["labels"].get("gemastik.component") == "ai-plane":
        ai_plane.append({"id": volume["id"], "path": "docker:volume:" + volume["id"], "labels": volume["labels"], "sizeBytes": volume["sizeBytes"], "inUseByOther": volume["inUseByOther"]})

active_slot = {
    "locked": False,
    "lockOwner": None,
    "lockRunKey": None,
    "lockExpiresAt": None,
    "lockMaintenance": False,
    "activeSessions": [],
}
lock_file = layout["hostLockFile"]
if os.path.lexists(lock_file):
    active_slot["locked"] = True
    try:
        with open(lock_file, "r", encoding="utf-8") as handle:
            lock_data = json.load(handle)
        owner_value = str(lock_data.get("owner", "unknown"))
        run_key_value = lock_data.get("runKey")
        if isinstance(run_key_value, str):
            active_slot["lockRunKey"] = run_key_value
        expires_value = lock_data.get("expiresAt")
        if isinstance(expires_value, str):
            active_slot["lockExpiresAt"] = expires_value
        active_slot["lockOwner"] = owner_value
        active_slot["lockMaintenance"] = owner_value.startswith("decommission:") or (
            isinstance(run_key_value, str) and run_key_value.startswith("maintenance:")
        )
    except Exception:
        active_slot["lockOwner"] = "unknown"
        active_slot["lockMaintenance"] = True
maintenance_file = layout.get("maintenanceFile")
if maintenance_file and os.path.lexists(maintenance_file):
    active_slot["locked"] = True
    active_slot["lockMaintenance"] = True
    try:
        with open(maintenance_file, "r", encoding="utf-8") as handle:
            maintenance_data = json.load(handle)
        if isinstance(maintenance_data, dict):
            if isinstance(maintenance_data.get("owner"), str) and active_slot["lockOwner"] is None:
                active_slot["lockOwner"] = maintenance_data.get("owner")
            if isinstance(maintenance_data.get("runKey"), str) and active_slot["lockRunKey"] is None:
                active_slot["lockRunKey"] = maintenance_data.get("runKey")
    except Exception:
        pass
queue_file = layout["queueFile"]
if os.path.isfile(queue_file):
    try:
        conn = sqlite3.connect("file:%s?mode=ro" % queue_file, uri=True, timeout=2)
        try:
            tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            if "sessions" in tables:
                cols = [row[1] for row in conn.execute("PRAGMA table_info(sessions)")]
                if "status" in cols and "id" in cols:
                    for sid, status in conn.execute("SELECT id, status FROM sessions"):
                        if status not in ("inactive", "failed", "completed", "done"):
                            active_slot["activeSessions"].append("session:%s:%s" % (sid, status))
            if "preview_sessions" in tables:
                cols = [row[1] for row in conn.execute("PRAGMA table_info(preview_sessions)")]
                if "status" in cols and "id" in cols:
                    for sid, status in conn.execute(
                        "SELECT id, status FROM preview_sessions WHERE status IN ('reserved','provisioning','ready','stopping','cleaning')"
                    ):
                        active_slot["activeSessions"].append("preview:%s:%s" % (sid, status))
            if "nightly_reservations" in tables:
                cols = [row[1] for row in conn.execute("PRAGMA table_info(nightly_reservations)")]
                if "status" in cols and "id" in cols:
                    for rid, status in conn.execute(
                        "SELECT id, status FROM nightly_reservations WHERE status IN ('waiting','granted','active')"
                    ):
                        active_slot["activeSessions"].append("nightly:%s:%s" % (rid, status))
            if "preview_routes" in tables:
                cols = [row[1] for row in conn.execute("PRAGMA table_info(preview_routes)")]
                if "state" in cols and "hostname" in cols:
                    for hostname, state in conn.execute(
                        "SELECT hostname, state FROM preview_routes WHERE state = 'active'"
                    ):
                        active_slot["activeSessions"].append("route:%s:%s" % (hostname, state))
            if not any(table in tables for table in ("sessions", "preview_sessions")):
                probe_errors.append("Tabel sesi tidak ditemukan pada antrean")
        finally:
            conn.close()
    except Exception:
        probe_errors.append("Antrean host tidak dapat diperiksa")

output = {
    "hostname": socket.gethostname(),
    "uid": uid,
    "user": user,
    "home": home,
    "runtimeDir": runtime_dir,
    "layout": layout,
    "installationFilePresent": bool(installation_present),
    "installation": installation,
    "installationError": installation_error,
    "entries": entries,
    "systemdUnits": systemd_units,
    "runtimeEntries": runtime_entries,
    "processes": processes,
    "vms": vms,
    "legacy": legacy,
    "docker": docker_info,
    "aiPlane": ai_plane,
    "activeSlot": active_slot,
    "errors": probe_errors
}
sys.stdout.write(json.dumps(output))
`;

const PYTHON_APPLY_BODY = String.raw`
import fcntl, os, sys, pwd, json, stat as statmod, shutil, subprocess, time, signal, posixpath

installation_id = _PAYLOAD.get("installationId")
repository = _PAYLOAD.get("repository")
actions = _PAYLOAD.get("actions", [])
maintenance = _PAYLOAD.get("maintenance")
try:
    uid = os.getuid()
    home = pwd.getpwuid(uid).pw_dir
except Exception:
    uid = 0
    home = os.environ.get("HOME", "/")
config_home = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
runtime_dir = os.environ.get("XDG_RUNTIME_DIR") or ("/run/user/%d" % uid)
install_root = os.path.join(home, ".gemastik")
state_dir = os.path.join(install_root, "state")
systemd_user = os.path.join(config_home, "systemd", "user")
runtime_root = os.path.join(runtime_dir, "gemastik")
allowed_roots = [install_root, systemd_user, runtime_root]
cache_exact_roots = set()

def normalize_cache_candidate(value):
    if not isinstance(value, str) or not value:
        return None
    if "\0" in value or "\n" in value or "\r" in value:
        return None
    if not value.startswith("/") or ".." in value.split("/"):
        return None
    normalized = posixpath.normpath(value)
    if normalized in ("/", home, install_root, state_dir):
        return None
    for forbidden in ("/etc", "/proc", "/sys", "/dev", "/srv/production"):
        if normalized == forbidden or normalized.startswith(forbidden + "/"):
            return None
    if normalized.startswith("/mnt/model-storage"):
        parts = normalized.split("/")
        if len(parts) != 5 or parts[2] != "model-storage" or not parts[3].startswith("gemastik-") or parts[4] != "cache":
            return None
        try:
            if int(parts[3].split("-", 1)[1]) != uid:
                return None
        except Exception:
            return None
    return normalized

def _iso_at(ms):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ms / 1000.0))

def _read_json_file(path_value):
    try:
        with open(path_value, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None
    except Exception:
        return "invalid"

def _atomic_write_json(path_value, data):
    directory = os.path.dirname(path_value)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    tmp = os.path.join(directory, ".%s.tmp.%d" % (os.path.basename(path_value), os.getpid()))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path_value)
        try:
            dfd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        except Exception:
            pass
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except Exception:
                pass

def maintenance_action(request):
    if not isinstance(request, dict):
        return {"ok": False, "error": "Permintaan pemeliharaan tidak valid"}
    action = request.get("action")
    inst = request.get("installationId")
    plan_digest = request.get("planDigest")
    owner = request.get("owner")
    run_key = request.get("runKey")
    token = request.get("token")
    ttl_ms = request.get("ttlMs")
    if action not in ("acquire", "renew", "verify", "release"):
        return {"ok": False, "error": "Aksi pemeliharaan tidak dikenal"}
    if not all(isinstance(value, str) and value for value in (inst, plan_digest, owner, run_key, token)):
        return {"ok": False, "error": "Binding pemeliharaan tidak lengkap"}
    if inst != installation_id:
        return {"ok": False, "error": "ID instalasi pemeliharaan tidak cocok"}
    if owner != "decommission:" + inst or run_key != "maintenance:" + inst:
        return {"ok": False, "error": "Identitas pemeliharaan tidak cocok"}
    if not isinstance(ttl_ms, (int, float)) or ttl_ms <= 0:
        return {"ok": False, "error": "TTL pemeliharaan tidak valid"}
    host_lock_file = os.path.join(state_dir, "host.lock")
    marker_file = os.path.join(state_dir, "maintenance.json")
    now_ms = int(time.time() * 1000)
    heartbeat = _iso_at(now_ms)
    expires = _iso_at(now_ms + int(ttl_ms))
    current_lock = _read_json_file(host_lock_file)
    current_marker = _read_json_file(marker_file)
    if current_lock == "invalid":
        return {"ok": False, "error": "host.lock tidak dapat dibaca"}
    if current_marker == "invalid":
        return {"ok": False, "error": "maintenance.json tidak dapat dibaca"}

    def lock_owned(record):
        return (
            isinstance(record, dict)
            and record.get("owner") == owner
            and record.get("runKey") == run_key
            and record.get("token") == token
        )

    def marker_owned(record, require_plan):
        return (
            isinstance(record, dict)
            and record.get("installationId") == inst
            and record.get("owner") == owner
            and record.get("runKey") == run_key
            and record.get("token") == token
            and (not require_plan or record.get("planDigest") == plan_digest)
        )

    if action == "release":
        if current_lock is None and current_marker is None:
            return {"ok": True}
        if current_lock is not None and not lock_owned(current_lock):
            return {"ok": False, "error": "Kunci host bukan milik token pemeliharaan ini"}
        if current_marker is not None and not marker_owned(current_marker, True):
            return {"ok": False, "error": "Penanda pemeliharaan bukan milik token ini"}
        try:
            if os.path.lexists(marker_file):
                os.unlink(marker_file)
            if os.path.lexists(host_lock_file):
                os.unlink(host_lock_file)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": True}

    if action in ("renew", "verify"):
        if not lock_owned(current_lock) or not marker_owned(current_marker, True):
            return {"ok": False, "error": "Token atau identitas pemeliharaan tidak cocok"}
        acquired_at = (
            current_lock.get("acquiredAt")
            if isinstance(current_lock.get("acquiredAt"), str)
            else heartbeat
        )
        lock_record = {
            "schemaVersion": 1,
            "runKey": run_key,
            "owner": owner,
            "pid": os.getpid(),
            "acquiredAt": acquired_at,
            "expiresAt": expires,
            "token": token,
            "maintenance": True,
        }
        marker_record = {
            "schemaVersion": 1,
            "installationId": inst,
            "planDigest": plan_digest,
            "owner": owner,
            "runKey": run_key,
            "token": token,
            "phase": "exclusive",
            "pid": os.getpid(),
            "acquiredAt": acquired_at,
            "heartbeatAt": heartbeat,
            "expiresAt": expires,
        }
        try:
            _atomic_write_json(host_lock_file, lock_record)
            _atomic_write_json(marker_file, marker_record)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": True}

    if current_lock is not None and not lock_owned(current_lock):
        return {"ok": False, "error": "Kunci host sedang dipegang proses lain"}
    if current_marker is not None and not marker_owned(current_marker, False):
        return {"ok": False, "error": "Penanda pemeliharaan dimiliki proses lain"}
    acquired_at = (
        current_lock.get("acquiredAt")
        if lock_owned(current_lock) and isinstance(current_lock.get("acquiredAt"), str)
        else heartbeat
    )
    lock_record = {
        "schemaVersion": 1,
        "runKey": run_key,
        "owner": owner,
        "pid": os.getpid(),
        "acquiredAt": acquired_at,
        "expiresAt": expires,
        "token": token,
        "maintenance": True,
    }
    try:
        if current_lock is None:
            os.makedirs(state_dir, mode=0o700, exist_ok=True)
            fd = os.open(host_lock_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(lock_record, handle, indent=2, sort_keys=True)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
        else:
            _atomic_write_json(host_lock_file, lock_record)
    except FileExistsError:
        return {"ok": False, "error": "Kunci host direbut proses lain"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    marker_record = {
        "schemaVersion": 1,
        "installationId": inst,
        "planDigest": plan_digest,
        "owner": owner,
        "runKey": run_key,
        "token": token,
        "phase": "exclusive",
        "pid": os.getpid(),
        "acquiredAt": acquired_at,
        "heartbeatAt": heartbeat,
        "expiresAt": expires,
    }
    try:
        _atomic_write_json(marker_file, marker_record)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True}

def failed(action_id, msg):
    return {"id": action_id, "status": "failed", "changed": False, "error": str(msg)[:300]}

def ok(action_id, changed):
    return {"id": action_id, "status": "ok" if changed else "noop", "changed": bool(changed)}

def within(parent, child):
    try:
        parent = os.path.abspath(parent)
        child = os.path.abspath(child)
        return child == parent or child.startswith(parent.rstrip("/") + "/")
    except Exception:
        return False

def resolve_installed_cache_root():
    candidates = set()
    installation_file = os.path.join(state_dir, "installation.json")
    if os.path.isfile(installation_file):
        try:
            with open(installation_file, "r", encoding="utf-8") as handle:
                installation = json.load(handle)
            if isinstance(installation, dict) and isinstance(installation.get("assets"), list):
                for asset in installation.get("assets"):
                    if not isinstance(asset, dict) or asset.get("scope") != "server":
                        continue
                    if asset.get("kind") == "cache-root" or (asset.get("kind") == "directory" and asset.get("name") == "cache"):
                        candidate = normalize_cache_candidate(asset.get("location"))
                        if candidate is not None:
                            candidates.add(candidate)
        except Exception:
            pass
    payload_candidate = normalize_cache_candidate(_PAYLOAD.get("cacheRoot"))
    if payload_candidate is not None:
        candidates.add(payload_candidate)
    if len(candidates) == 1:
        return next(iter(candidates))
    if len(candidates) > 1:
        return None
    return os.path.join(install_root, "cache")

installed_cache_root = resolve_installed_cache_root()
if installed_cache_root is not None and installed_cache_root != install_root and not within(install_root, installed_cache_root):
    allowed_roots.append(installed_cache_root)
    cache_exact_roots.add(installed_cache_root)

def validate_cache_root_path(norm):
    if os.path.lexists(norm) and os.path.islink(norm):
        raise ValueError("cacheRoot adalah symlink")
    parts = [part for part in norm.split("/") if part]
    current = "/"
    for part in parts:
        current = posixpath.join(current, part)
        if not os.path.lexists(current):
            break
        st = os.lstat(current)
        if statmod.S_ISLNK(st.st_mode):
            raise ValueError("cacheRoot melalui symlink")
        if not statmod.S_ISDIR(st.st_mode):
            raise ValueError("komponen cacheRoot bukan direktori")
        if current == norm:
            if uid > 0 and st.st_uid != uid:
                raise ValueError("cacheRoot bukan milik user")
            if st.st_mode & 0o022:
                raise ValueError("cacheRoot dapat ditulis pengguna lain")
        elif current == posixpath.dirname(norm):
            if uid > 0 and st.st_uid != uid:
                raise ValueError("induk cacheRoot bukan milik user")
            if st.st_mode & 0o022:
                raise ValueError("induk cacheRoot dapat ditulis pengguna lain")
    parent = posixpath.dirname(norm)
    if os.path.lexists(parent):
        st_parent = os.lstat(parent)
        if statmod.S_ISDIR(st_parent.st_mode):
            if uid > 0 and st_parent.st_uid != uid:
                raise ValueError("induk cacheRoot bukan milik user")
            if st_parent.st_mode & 0o022:
                raise ValueError("induk cacheRoot dapat ditulis pengguna lain")

def validate_path(target):
    if not isinstance(target, str) or not target or "\0" in target or "\n" in target or "\r" in target:
        raise ValueError("path tidak valid")
    if ".." in target.split("/"):
        raise ValueError("path mengandung ..")
    if not target.startswith("/"):
        raise ValueError("path wajib absolut")
    norm = posixpath.normpath(target)
    if not any(within(root, norm) and (norm != root or norm in cache_exact_roots) for root in allowed_roots):
        raise ValueError("path di luar root yang diizinkan")
    if norm in cache_exact_roots:
        validate_cache_root_path(norm)
    if os.path.lexists(norm) and os.path.islink(norm):
        return norm
    # periksa komponen induk: tolak symlink dan mount asing
    for root in allowed_roots:
        if within(root, norm) and norm != root:
            rel = os.path.relpath(norm, root)
            parts = rel.split(os.sep)
            current = root
            for part in parts[:-1]:
                current = os.path.join(current, part)
                if not os.path.lexists(current):
                    break
                st = os.lstat(current)
                if statmod.S_ISLNK(st.st_mode):
                    raise ValueError("induk path adalah symlink")
                if os.path.ismount(current):
                    raise ValueError("induk path adalah mount asing")
            break
    return norm

def has_nested_mount_or_link_parent(target):
    parent = os.path.dirname(target)
    try:
        pst = os.lstat(parent)
        tst = os.lstat(target)
    except Exception:
        return False
    if pst.st_dev != tst.st_dev:
        return True
    if statmod.S_ISDIR(tst.st_mode):
        for base, dirs, files in os.walk(target, followlinks=False):
            st_base = os.lstat(base)
            if os.path.ismount(base):
                return True
            pbase = os.lstat(os.path.dirname(base)) if base != target else None
            for name in list(dirs) + list(files):
                full = os.path.join(base, name)
                try:
                    st = os.lstat(full)
                except Exception:
                    continue
                if statmod.S_ISDIR(st.st_mode):
                    if os.path.ismount(full): return True
                    if st.st_dev != st_base.st_dev: return True
                elif statmod.S_ISLNK(st.st_mode):
                    continue
    return False

def remove_path(action):
    try:
        target = validate_path(action["target"])
    except Exception as exc:
        return failed(action["id"], exc)
    if not os.path.lexists(target):
        return ok(action["id"], False)
    st = os.lstat(target)
    is_link = statmod.S_ISLNK(st.st_mode)
    if action["kind"] == "remove-symlink":
        if not is_link:
            return failed(action["id"], "target bukan symlink")
        try:
            os.unlink(target)
            return ok(action["id"], True)
        except Exception as exc:
            return failed(action["id"], exc)
    if is_link:
        return failed(action["id"], "target adalah symlink; gunakan remove-symlink")
    if has_nested_mount_or_link_parent(target):
        return failed(action["id"], "mount asing atau symlink terdeteksi")
    try:
        if statmod.S_ISDIR(st.st_mode):
            if os.path.ismount(target):
                return failed(action["id"], "target adalah mount asing")
            shutil.rmtree(target)
        else:
            os.unlink(target)
        return ok(action["id"], True)
    except Exception as exc:
        return failed(action["id"], exc)

def stop_unit(action):
    unit = action["target"]
    if not isinstance(unit, str) or not unit.startswith("gemastik-") or not any(unit.endswith(s) for s in (".service", ".socket", ".timer")):
        return failed(action["id"], "nama unit tidak diizinkan")
    try:
        r = subprocess.run(["systemctl", "--user", "disable", "--now", unit], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if r.returncode == 0:
            return ok(action["id"], True)
        msg = (r.stderr or r.stdout).decode("utf-8", "replace")
        if "not loaded" in msg or "does not exist" in msg or "not found" in msg:
            return ok(action["id"], False)
        return failed(action["id"], msg)
    except Exception as exc:
        return failed(action["id"], exc)

def stop_process(action):
    target = action["target"]
    if not isinstance(target, str) or not target.startswith("/proc/"):
        return failed(action["id"], "target proses tidak valid")
    pid_text = target[len("/proc/"):]
    if not pid_text.isdigit():
        return failed(action["id"], "pid tidak valid")
    pid = int(pid_text)
    if pid <= 1:
        return failed(action["id"], "pid tidak aman")
    try:
        with open("/proc/%d/cmdline" % pid, "rb") as handle:
            cmdline = handle.read().decode("utf-8", "replace")
    except FileNotFoundError:
        return ok(action["id"], False)
    except Exception as exc:
        return failed(action["id"], exc)
    if "gemastik" not in cmdline and install_root not in cmdline and (installed_cache_root is None or installed_cache_root not in cmdline):
        return failed(action["id"], "proses bukan milik instalasi")
    try:
        os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            if not os.path.exists("/proc/%d" % pid):
                return ok(action["id"], True)
            time.sleep(0.1)
        os.kill(pid, signal.SIGKILL)
        return ok(action["id"], True)
    except ProcessLookupError:
        return ok(action["id"], False)
    except Exception as exc:
        return failed(action["id"], exc)

def docker_labels(kind, target):
    if kind == "docker-remove-container":
        data = subprocess.run(["docker", "inspect", "--format", "{{json .Config.Labels}}", target], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        if data.returncode != 0: return None
        return json.loads(data.stdout.decode("utf-8") or "{}") or {}
    if kind == "docker-remove-image":
        data = subprocess.run(["docker", "image", "inspect", "--format", "{{json .Config.Labels}}", target], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        if data.returncode != 0: return None
        return json.loads(data.stdout.decode("utf-8") or "{}") or {}
    if kind == "docker-remove-volume":
        data = subprocess.run(["docker", "volume", "inspect", "--format", "{{json .Labels}}", target], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        if data.returncode != 0: return None
        return json.loads(data.stdout.decode("utf-8") or "{}") or {}
    if kind == "docker-remove-network":
        data = subprocess.run(["docker", "network", "inspect", "--format", "{{json .Labels}}", target], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        if data.returncode != 0: return None
        return json.loads(data.stdout.decode("utf-8") or "{}") or {}
    return {}

def docker_remove(action):
    kind = action["kind"]
    target = action["target"]
    if not isinstance(target, str) or not target or any(c in target for c in "\0\n\r "):
        return failed(action["id"], "target docker tidak valid")
    try:
        labels = docker_labels(kind, target)
    except Exception as exc:
        return failed(action["id"], exc)
    if labels is None:
        return ok(action["id"], False)
    if not isinstance(labels, dict):
        return failed(action["id"], "label docker tidak terbaca")
    if labels.get("gemastik.repository") != repository or labels.get("gemastik.installationId") != installation_id:
        return failed(action["id"], "label instalasi tidak cocok")
    if labels.get("gemastik.ownership") == "shared":
        return failed(action["id"], "objek bersama tidak boleh dihapus")
    commands = {
        "docker-remove-container": ["docker", "rm", "-f", target],
        "docker-remove-image": ["docker", "rmi", target],
        "docker-remove-volume": ["docker", "volume", "rm", target],
        "docker-remove-network": ["docker", "network", "rm", target],
    }
    cmd = commands.get(kind)
    if cmd is None:
        return failed(action["id"], "jenis aksi docker tidak dikenal")
    try:
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
        msg = (r.stderr or r.stdout).decode("utf-8", "replace")
        if r.returncode == 0:
            return ok(action["id"], True)
        if "No such" in msg or "not found" in msg:
            return ok(action["id"], False)
        return failed(action["id"], msg)
    except Exception as exc:
        return failed(action["id"], exc)

results = []
maintenance_result = None
if actions and (not isinstance(maintenance, dict) or maintenance.get("action") != "verify"):
    sys.stdout.write(json.dumps({
        "results": [failed(str(action.get("id")), "Aksi membutuhkan fencing pemeliharaan") for action in actions if isinstance(action, dict)],
        "maintenance": {"ok": False, "error": "Fencing pemeliharaan wajib untuk mutasi"},
    }))
    sys.exit(0)
try:
    operation_lock = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(operation_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.stdout.write(json.dumps({
        "results": [],
        "maintenance": {"ok": False, "error": "Operasi pembongkaran lain masih memegang lock host"},
    }))
    sys.exit(0)
if isinstance(maintenance, dict):
    maintenance_result = maintenance_action(maintenance)
    maintenance_mode = maintenance.get("action")
    if maintenance_mode != "verify":
        sys.stdout.write(json.dumps({"results": [], "maintenance": maintenance_result}))
        sys.exit(0)
    if not maintenance_result.get("ok"):
        fencing_errors = []
        for action in actions:
            action_id = action.get("id") if isinstance(action, dict) else str(action)
            fencing_errors.append(
                failed(
                    str(action_id),
                    "Fencing pemeliharaan ditolak: %s" % maintenance_result.get("error", "tidak diketahui"),
                )
            )
        sys.stdout.write(json.dumps({"results": fencing_errors, "maintenance": maintenance_result}))
        sys.exit(0)
for action in actions:
    if not isinstance(action, dict):
        results.append(failed(str(action), "aksi tidak valid"))
        continue
    kind = action.get("kind")
    if kind in ("remove-path", "remove-symlink"):
        results.append(remove_path(action))
    elif kind == "stop-disable-unit":
        results.append(stop_unit(action))
    elif kind == "stop-process":
        results.append(stop_process(action))
    elif kind == "stop-vm":
        # VM dihentikan melalui prosesnya; target berupa path runtime yang aman atau proses
        if isinstance(action.get("target"), str) and action["target"].startswith("/proc/"):
            results.append(stop_process(action))
        else:
            results.append(remove_path({**action, "kind": "remove-path"}))
    elif kind in ("docker-remove-container", "docker-remove-image", "docker-remove-volume", "docker-remove-network"):
        results.append(docker_remove(action))
    else:
        results.append(failed(str(action.get("id")), "jenis aksi tidak diizinkan"))

output = {"results": results}
if maintenance_result is not None:
    output["maintenance"] = maintenance_result
sys.stdout.write(json.dumps(output))
`;

function createSshHostForAlias(hostAlias: string, transport: RemoteTransport): DecommissionHost {
  const host: DecommissionHost = {
    async probe(request) {
      const script = wrapPythonScript(PYTHON_PROBE_BODY, {
        scopes: request.scopes,
        now: request.now,
      });
      const result = await transport.execute(hostAlias, script);
      const parsed = parseJsonOutput(result, "Probe host", isRemoteObservationValue);
      return parsed;
    },
    async apply(request) {
      const script = wrapPythonScript(PYTHON_APPLY_BODY, {
        installationId: request.installationId,
        repository: request.repository,
        actions: request.actions,
        ...(request.cacheRoot ? { cacheRoot: request.cacheRoot } : {}),
        ...(request.maintenance ? { maintenance: request.maintenance } : {}),
      });
      const result = await transport.execute(hostAlias, script);
      return parseJsonOutput(result, "Eksekusi host", isRemoteApplyResultValue);
    },
  };
  return host;
}

export function createRemoteHost(
  hostAlias: string,
  transport: RemoteTransport = createDefaultTransport(),
): DecommissionHost {
  return createSshHostForAlias(validateHostAlias(hostAlias), transport);
}

function normalizeRemotePath(value: string): string {
  if (!value.startsWith("/") || /[\0\r\n]/.test(value)) return value;
  const normalized = path.posix.normalize(value);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function isCacheRootInventoryAsset(asset: InstallationAsset): boolean {
  if (asset.scope !== "server") return false;
  return asset.kind === "cache-root" || (asset.kind === "directory" && asset.name === "cache");
}

function inventoryCacheRootCandidates(inventory: InstallationInventory | null): string[] {
  if (!inventory) return [];
  const roots = new Set<string>();
  for (const asset of inventory.assets) {
    if (!isCacheRootInventoryAsset(asset)) continue;
    if (typeof asset.location !== "string" || !asset.location.startsWith("/")) continue;
    if (asset.location.split("/").includes("..")) continue;
    roots.add(normalizeRemotePath(asset.location));
  }
  return [...roots].sort();
}

function isSafeRemoteCacheRoot(rootInput: string, obs: RemoteObservation): boolean {
  if (!rootInput.startsWith("/") || /[\0\r\n]/.test(rootInput)) return false;
  if (rootInput.split("/").includes("..")) return false;
  const root = normalizeRemotePath(rootInput);
  if (root === "/" || root === normalizeRemotePath(obs.home)) return false;
  if (root === normalizeRemotePath(obs.layout.installRoot)) return false;
  if (root.startsWith("/mnt/model-storage")) {
    const match = /^\/mnt\/model-storage\/gemastik-([1-9][0-9]*)\/cache$/.exec(root);
    if (!match) return false;
    if (obs.uid > 0 && Number(match[1]) !== obs.uid) return false;
  }
  for (const forbidden of ["/etc", "/proc", "/sys", "/dev", "/srv/production"]) {
    if (root === forbidden || root.startsWith(`${forbidden}/`)) return false;
  }
  return true;
}

function observationCacheRoot(obs: RemoteObservation): string | null {
  const candidate = normalizeRemotePath(obs.layout.cache);
  return isSafeRemoteCacheRoot(candidate, obs) ? candidate : null;
}

function observedPathMap(obs: RemoteObservation): Map<string, ObservedEntry> {
  const map = new Map<string, ObservedEntry>();
  for (const entry of [...obs.entries, ...obs.runtimeEntries]) {
    map.set(normalizeRemotePath(entry.path), { ...entry, path: normalizeRemotePath(entry.path) });
  }
  for (const unit of obs.systemdUnits) {
    if (!unit.path) continue;
    const normalized = normalizeRemotePath(unit.path);
    if (!map.has(normalized)) {
      map.set(normalized, {
        path: normalized,
        type: "file",
        sizeBytes: 0,
        target: null,
        root: "systemd",
        isMount: false,
      });
    }
  }
  return map;
}

function parseConsumers(value: string | undefined): InventoryConsumers {
  if (value === "nightly" || value === "preview" || value === "both" || value === "none") {
    return value;
  }
  return "both";
}

function timestampFields(
  now: string,
  previous?: InstallationAsset,
): Pick<InstallationAsset, "createdAt" | "updatedAt" | "lastUsedAt" | "lastVerifiedAt"> {
  return {
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: previous?.lastUsedAt ?? null,
    lastVerifiedAt: now,
  };
}

function makeObservedAsset(input: {
  id: string;
  kind: string;
  scope: DecommissionScope;
  name: string;
  location: string;
  owner: string;
  ownership: InventoryOwnership;
  function: string;
  consumers: InventoryConsumers;
  label: string | null;
  installationId: string | null;
  sizeBytes: number | null;
  checksum: string | null;
  status: InstallationAsset["status"];
  state: string;
  verification: string;
  cleanupAction: string;
  now: string;
}): InstallationAsset {
  const { now, ...rest } = input;
  return {
    ...rest,
    ...timestampFields(now),
  };
}

function findObservedDocker(
  obs: RemoteObservation,
  resource: "containers" | "images" | "volumes" | "networks",
  idOrName: string,
): ObservedDockerObject | null {
  const items = obs.docker[resource];
  return items.find((item) => item.id === idOrName || item.name === idOrName) ?? null;
}

function dockerResourceFromKind(
  kind: string,
): "containers" | "images" | "volumes" | "networks" | null {
  switch (kind) {
    case "docker-container":
      return "containers";
    case "docker-image":
      return "images";
    case "docker-volume":
      return "volumes";
    case "docker-network":
      return "networks";
    default:
      return null;
  }
}

function classifyDockerOwnership(
  labels: Record<string, string>,
  installationId: string,
  inUseByOther: boolean,
): InventoryOwnership {
  if (labels["gemastik.ownership"] === "shared" || inUseByOther) return "shared";
  if (labels["gemastik.ownership"] === "out-of-scope") return "out-of-scope";
  const labelRepo = labels["gemastik.repository"];
  if (labelRepo !== undefined && labelRepo !== REPOSITORY) return "out-of-scope";
  const labelInstallation = labels["gemastik.installationId"];
  if (labelInstallation !== undefined && labelInstallation !== installationId)
    return "out-of-scope";
  if (labelRepo === REPOSITORY && labelInstallation === installationId) return "project-exclusive";
  return "unknown";
}

function observedServerAssets(
  obs: RemoteObservation,
  inventory: InstallationInventory | null,
  installationId: string,
  now: string,
): InstallationAsset[] {
  const assets: InstallationAsset[] = [];
  const pathMap = observedPathMap(obs);
  const inventoryAssets = (inventory?.assets ?? []).filter(
    (asset) => asset.scope === "server" || asset.scope === "docker" || asset.scope === "ai-plane",
  );
  const claimedLocations = new Set<string>();
  const claimedProcessPids = new Set<number>();

  for (const asset of inventoryAssets) {
    if (asset.scope !== "server") continue;
    claimedLocations.add(normalizeRemotePath(asset.location));
    const updated: InstallationAsset = { ...asset };
    if (asset.kind === "systemd-unit") {
      const unitName = asset.name;
      const unit = obs.systemdUnits.find((item) => item.name === unitName);
      updated.state = unit ? (unit.active ? "active" : "stopped") : "absent";
      updated.verification = `${asset.verification}; diperiksa ${now}`;
    } else if (asset.kind === "process") {
      const match = /^\/proc\/([1-9][0-9]*)$/.exec(asset.location);
      const pid = match?.[1] ? Number(match[1]) : Number.NaN;
      const found = Number.isSafeInteger(pid) && obs.processes.some((proc) => proc.pid === pid);
      if (Number.isSafeInteger(pid)) claimedProcessPids.add(pid);
      updated.state = found ? "running" : "absent";
      updated.verification = `${asset.verification}; diperiksa ${now}`;
    } else if (asset.kind === "vm") {
      const found = obs.vms.find(
        (vm) =>
          vm.name === asset.name ||
          (vm.path !== null &&
            normalizeRemotePath(vm.path) === normalizeRemotePath(asset.location)),
      );
      updated.state = found ? "running" : "absent";
      updated.verification = `${asset.verification}; diperiksa ${now}`;
    } else if (
      asset.kind === "docker-container" ||
      asset.kind === "docker-image" ||
      asset.kind === "docker-volume" ||
      asset.kind === "docker-network"
    ) {
      const resource = dockerResourceFromKind(asset.kind);
      const idOrName = parseDockerAssetId(asset.location, asset.id);
      const found = resource && idOrName ? findObservedDocker(obs, resource, idOrName) : null;
      updated.state = found ? "present" : "absent";
      if (found && found.sizeBytes > 0) updated.sizeBytes = found.sizeBytes;
      updated.verification = `${asset.verification}; diperiksa ${now}`;
    } else {
      const entry = pathMap.get(normalizeRemotePath(asset.location));
      updated.state = entry ? (entry.type === "symlink" ? "symlink" : "present") : "absent";
      if (entry && entry.type === "file") updated.sizeBytes = entry.sizeBytes;
      updated.verification = `${asset.verification}; diperiksa ${now}`;
    }
    updated.updatedAt = now;
    updated.lastVerifiedAt = now;
    assets.push(updated);
  }

  const transientStateFiles = new Set<string>([
    normalizeRemotePath(obs.layout.hostLockFile),
    ...(obs.layout.maintenanceFile ? [normalizeRemotePath(obs.layout.maintenanceFile)] : []),
  ]);
  for (const entry of obs.entries) {
    const normalized = normalizeRemotePath(entry.path);
    if (claimedLocations.has(normalized)) continue;
    if (normalized === normalizeRemotePath(obs.layout.installRoot)) continue;
    if (transientStateFiles.has(normalized)) continue;
    const coveredByAsset = inventoryAssets.some((asset) => {
      if (asset.scope !== "server") return false;
      const location = normalizeRemotePath(asset.location);
      if (path.posix.isAbsolute(location) && path.posix.isAbsolute(normalized)) {
        if (pathInside(location, normalized) && normalized !== location) return true;
        if (entry.type === "directory" && pathInside(normalized, location)) return true;
      }
      return false;
    });
    if (coveredByAsset) continue;
    if (
      entry.root === "systemd" &&
      /(^|\/)gemastik-ephemeral-|gemastik-jit\.slice/.test(normalized)
    ) {
      continue;
    }
    assets.push(
      makeObservedAsset({
        id: `server-untracked-${sha256Text(normalized).slice(0, 12)}`,
        kind:
          entry.type === "symlink" ? "symlink" : entry.type === "directory" ? "directory" : "file",
        scope: "server",
        name: path.posix.basename(normalized),
        location: normalized,
        owner: obs.user,
        ownership: "unknown",
        function: "Entri tidak tercatat dalam inventaris instalasi",
        consumers: "none",
        label: null,
        installationId: null,
        sizeBytes: entry.sizeBytes,
        checksum: null,
        status: "unknown",
        state: "present",
        verification: `Ditemukan saat pemindaian layout ${now}`,
        cleanupAction: "Perlu verifikasi kepemilikan sebelum ditangani",
        now,
      }),
    );
  }

  for (const entry of obs.runtimeEntries) {
    const normalized = normalizeRemotePath(entry.path);
    if (claimedLocations.has(normalized)) continue;
    if (normalized === normalizeRemotePath(obs.layout.runtimeRoot)) continue;
    assets.push(
      makeObservedAsset({
        id: `server-runtime-${sha256Text(normalized).slice(0, 12)}`,
        kind: normalized.endsWith(".sock")
          ? "socket"
          : entry.type === "symlink"
            ? "symlink"
            : "file",
        scope: "server",
        name: path.posix.basename(normalized),
        location: normalized,
        owner: obs.user,
        ownership: "unknown",
        function: "Entri runtime tidak tercatat dalam inventaris instalasi",
        consumers: "none",
        label: null,
        installationId: null,
        sizeBytes: entry.sizeBytes,
        checksum: null,
        status: "unknown",
        state: "present",
        verification: `Ditemukan saat pemindaian runtime ${now}`,
        cleanupAction: "Perlu verifikasi kepemilikan sebelum ditangani",
        now,
      }),
    );
  }

  const claimedUnitNames = new Set(
    inventoryAssets.filter((asset) => asset.kind === "systemd-unit").map((asset) => asset.name),
  );
  const legacyUnitNames = new Set<string>(LEGACY_UNIT_NAMES);
  for (const unit of obs.systemdUnits) {
    if (claimedUnitNames.has(unit.name) || legacyUnitNames.has(unit.name)) continue;
    const location = unit.path
      ? normalizeRemotePath(unit.path)
      : normalizeRemotePath(path.posix.join(obs.layout.systemdUser, unit.name));
    if (claimedLocations.has(location)) continue;
    assets.push(
      makeObservedAsset({
        id: `server-unit-${sha256Text(unit.name).slice(0, 12)}`,
        kind: "systemd-unit",
        scope: "server",
        name: unit.name,
        location,
        owner: obs.user,
        ownership: "unknown",
        function: "Unit systemd user di luar inventaris",
        consumers: "none",
        label: null,
        installationId: null,
        sizeBytes: 0,
        checksum: null,
        status: "unknown",
        state: unit.active ? "active" : "stopped",
        verification: `Teramati via systemd user ${now}`,
        cleanupAction: "Perlu verifikasi kepemilikan sebelum ditangani",
        now,
      }),
    );
  }

  const inventoryProcessLocations = new Set(
    inventoryAssets
      .filter((asset) => asset.kind === "process")
      .map((asset) => normalizeRemotePath(asset.location)),
  );
  for (const proc of obs.processes) {
    if (
      claimedProcessPids.has(proc.pid) ||
      inventoryProcessLocations.has(`/proc/${String(proc.pid)}`)
    ) {
      continue;
    }
    const mine =
      proc.command.includes("gemastik") ||
      proc.command.includes(normalizeRemotePath(obs.layout.installRoot));
    if (!mine) continue;
    assets.push(
      makeObservedAsset({
        id: `server-process-${String(proc.pid)}`,
        kind: "process",
        scope: "server",
        name: proc.name,
        location: `/proc/${String(proc.pid)}`,
        owner: proc.user,
        ownership: "project-exclusive",
        function: `Proses berjalan: ${proc.command.slice(0, 120)}`,
        consumers: "both",
        label: `pid:${String(proc.pid)}`,
        installationId,
        sizeBytes: 0,
        checksum: null,
        status: "active",
        state: "running",
        verification: `Teramati di /proc saat pemindaian ${now}`,
        cleanupAction: "Hentikan proses milik proyek",
        now,
      }),
    );
  }

  const inventoryVmNames = new Set(
    inventoryAssets.filter((asset) => asset.kind === "vm").map((asset) => asset.name),
  );
  for (const vm of obs.vms) {
    if (inventoryVmNames.has(vm.name)) continue;
    assets.push(
      makeObservedAsset({
        id: `server-vm-${sha256Text(vm.name).slice(0, 12)}`,
        kind: "vm",
        scope: "server",
        name: vm.name,
        location: vm.path ?? (vm.pid ? `/proc/${String(vm.pid)}` : `vm:${vm.name}`),
        owner: obs.user,
        ownership: "project-exclusive",
        function: "VM sementara proyek",
        consumers: "both",
        label: vm.pid ? `pid:${String(vm.pid)}` : null,
        installationId,
        sizeBytes: 0,
        checksum: null,
        status: "active",
        state: "running",
        verification: `Teramati saat pemindaian ${now}`,
        cleanupAction: "Hentikan dan hapus VM proyek",
        now,
      }),
    );
  }

  return assets;
}

function parseDockerAssetId(location: string, assetId: string): string | null {
  const match = /^docker:(?:container|image|volume|network):(.+)$/.exec(location);
  if (match?.[1]) return match[1];
  if (assetId.startsWith("docker:")) {
    const parts = assetId.split(":");
    const last = parts[parts.length - 1];
    return last && parts.length >= 3 ? last : null;
  }
  return null;
}

function observedDockerAssets(
  obs: RemoteObservation,
  inventory: InstallationInventory | null,
  installationId: string,
  now: string,
): { docker: InstallationAsset[]; aiPlane: InstallationAsset[] } {
  const inventoryByLocation = new Map<string, InstallationAsset>();
  for (const asset of inventory?.assets ?? []) {
    inventoryByLocation.set(asset.location, asset);
  }
  const docker: InstallationAsset[] = [];
  const aiPlane: InstallationAsset[] = [];
  const resources: Array<{
    resource: "containers" | "images" | "volumes" | "networks";
    kind: string;
    scope: DecommissionScope;
  }> = [
    { resource: "containers", kind: "docker-container", scope: "docker" },
    { resource: "images", kind: "docker-image", scope: "docker" },
    { resource: "volumes", kind: "docker-volume", scope: "docker" },
    { resource: "networks", kind: "docker-network", scope: "docker" },
  ];
  for (const { resource, kind, scope } of resources) {
    for (const obj of obs.docker[resource]) {
      const location = `docker:${kind.replace("docker-", "")}:${obj.id}`;
      const previous = inventoryByLocation.get(location);
      const ownership = classifyDockerOwnership(obj.labels, installationId, obj.inUseByOther);
      const effectiveOwnership =
        ownership === "unknown" && previous?.ownership === "project-exclusive"
          ? "unknown"
          : ownership;
      const inventoryOwnership = previous?.ownership === "shared" ? "shared" : effectiveOwnership;
      const asset: InstallationAsset = {
        id: previous?.id ?? `docker:${resource}:${obj.id}`,
        kind,
        scope,
        name: previous?.name ?? (obj.name || obj.id),
        location,
        owner: previous?.owner ?? obj.labels["gemastik.owner"] ?? obs.user,
        ownership: inventoryOwnership,
        function:
          previous?.function ?? `Objek Docker ${kind.replace("docker-", "")} milik instalasi`,
        consumers: previous?.consumers ?? parseConsumers(obj.labels["gemastik.consumers"]),
        label: obj.labels["gemastik.installationId"] ?? installationId,
        installationId: obj.labels["gemastik.installationId"] ?? installationId,
        sizeBytes: obj.sizeBytes > 0 ? obj.sizeBytes : (previous?.sizeBytes ?? 0),
        checksum: previous?.checksum ?? null,
        status: previous?.status ?? "active",
        state: "present",
        verification: `Label Docker diperiksa ${now}`,
        cleanupAction:
          inventoryOwnership === "project-exclusive"
            ? "Hapus objek Docker berlabel instalasi"
            : "Pertahankan objek bersama/di luar scope",
        ...timestampFields(now, previous),
      };
      docker.push(asset);
    }
  }
  for (const obj of obs.aiPlane) {
    const previous =
      inventoryByLocation.get(obj.path) ?? inventoryByLocation.get(`ai-plane:${obj.id}`);
    const ownership = classifyDockerOwnership(obj.labels, installationId, obj.inUseByOther);
    const effectiveOwnership =
      previous?.ownership === "shared" || ownership === "shared"
        ? "shared"
        : ownership === "unknown" && previous?.ownership === "project-exclusive"
          ? "unknown"
          : ownership;
    const asset: InstallationAsset = {
      id: previous?.id ?? `ai-plane:${obj.id}`,
      kind: "ai-plane-data",
      scope: "ai-plane",
      name: previous?.name ?? obj.id,
      location: obj.path,
      owner: previous?.owner ?? obj.labels["gemastik.owner"] ?? obs.user,
      ownership: effectiveOwnership,
      function: previous?.function ?? "Data AI Plane milik instalasi",
      consumers: previous?.consumers ?? parseConsumers(obj.labels["gemastik.consumers"]),
      label: obj.labels["gemastik.installationId"] ?? installationId,
      installationId: obj.labels["gemastik.installationId"] ?? installationId,
      sizeBytes: obj.sizeBytes,
      checksum: previous?.checksum ?? null,
      status: previous?.status ?? "active",
      state: "present",
      verification: `Data AI Plane diperiksa ${now}`,
      cleanupAction:
        effectiveOwnership === "project-exclusive"
          ? "Hapus data AI Plane berlabel instalasi"
          : "Pertahankan data bersama/di luar scope",
      ...timestampFields(now, previous),
    };
    aiPlane.push(asset);
  }
  return { docker, aiPlane };
}

function observedLegacyAssets(
  obs: RemoteObservation,
  inventory: InstallationInventory | null,
  now: string,
): { server: InstallationAsset[]; system: InstallationAsset[] } {
  const server: InstallationAsset[] = [];
  const system: InstallationAsset[] = [];
  const existingIds = new Set((inventory?.assets ?? []).map((asset) => asset.id));
  for (const item of obs.legacy) {
    if (!item.exists) continue;
    const id = `legacy:${item.kind}:${item.kind === "path" ? item.path : item.path.replace(/[\\/]/g, "-")}`;
    if (existingIds.has(id)) continue;
    const scope: DecommissionScope = item.kind === "path" ? "server" : "system";
    const asset = makeObservedAsset({
      id,
      kind:
        item.kind === "path"
          ? "legacy-path"
          : item.kind === "unit"
            ? "legacy-unit"
            : item.kind === "account"
              ? "legacy-account"
              : "legacy-network",
      scope,
      name:
        item.kind === "path" || item.kind === "unit" ? path.posix.basename(item.path) : item.path,
      location: item.path,
      owner: item.owner,
      ownership: "out-of-scope",
      function: item.detail,
      consumers: "none",
      label: null,
      installationId: null,
      sizeBytes: item.sizeBytes,
      checksum: null,
      status: "active",
      state: "present",
      verification: `Pemeriksaan baca-saja ${now}; bagian 6 rencana`,
      cleanupAction: "Tindakan administrator (bagian 6); bukan target decommission",
      now,
    });
    if (scope === "server") server.push(asset);
    else system.push(asset);
  }
  return { server, system };
}

function listAllFiles(root: string, depth = 0, accumulator: string[] = []): string[] {
  if (depth > 8 || !existsSync(root)) return accumulator;
  let entries: string[];
  try {
    entries = readdirSync(root).sort();
  } catch {
    return accumulator;
  }
  for (const name of entries) {
    const full = path.join(root, name);
    let stat: Stats;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    accumulator.push(full);
    if (stat.isDirectory() && !stat.isSymbolicLink()) listAllFiles(full, depth + 1, accumulator);
  }
  return accumulator;
}

function collectLaptopAssets(
  layout: HostLayout,
  inventory: InstallationInventory | null,
  installationId: string,
  now: string,
  repoRoot: string,
): InstallationAsset[] {
  const assets: InstallationAsset[] = [];
  const inventoryAssets = (inventory?.assets ?? []).filter((asset) => asset.scope === "laptop");
  const claimed = new Set<string>();
  for (const asset of inventoryAssets) {
    const location = path.resolve(asset.location);
    claimed.add(location);
    let present = false;
    let symlink = false;
    let sizeBytes = asset.sizeBytes;
    try {
      const stat = lstatSync(location);
      present = true;
      symlink = stat.isSymbolicLink();
      if (stat.isFile()) sizeBytes = stat.size;
    } catch {
      present = false;
    }
    assets.push({
      ...asset,
      sizeBytes,
      state: present ? (symlink ? "symlink" : "present") : "absent",
      verification: `${asset.verification}; diperiksa ${now}`,
      updatedAt: now,
      lastVerifiedAt: now,
    });
  }
  const tlsRoot = path.resolve(layout.laptopTls);
  for (const file of listAllFiles(tlsRoot)) {
    const resolved = path.resolve(file);
    if (claimed.has(resolved)) continue;
    if (resolved === tlsRoot) continue;
    let stat: Stats;
    try {
      stat = lstatSync(resolved);
    } catch {
      continue;
    }
    assets.push({
      id: `laptop-tls-${sha256Text(resolved).slice(0, 12)}`,
      kind: stat.isSymbolicLink() ? "symlink" : "tls-file",
      scope: "laptop",
      name: path.basename(resolved),
      location: resolved,
      owner: os.userInfo().username,
      ownership: "project-exclusive",
      function: "Sertifikat atau kunci TLS preview milik proyek",
      consumers: "preview",
      label: installationId,
      installationId,
      sizeBytes: stat.isFile() ? stat.size : 0,
      checksum: null,
      status: "active",
      state: "present",
      verification: `Ditemukan di direktori TLS proyek ${now}`,
      cleanupAction: "Hapus file TLS proyek; pertahankan CA utama mkcert",
      ...timestampFields(now),
    });
  }
  void repoRoot;
  return assets;
}

interface GithubCollected {
  collection: ScopeCollection;
}

function githubLocation(resource: string, repo: string, id: string): string {
  return `github:${resource}:${repo}:${id}`;
}

function parseGithubLocation(location: string): {
  resource: string;
  repo: string;
  id: string;
} | null {
  if (!location.startsWith("github:")) return null;
  const rest = location.slice("github:".length);
  const first = rest.indexOf(":");
  if (first <= 0) return null;
  const resource = rest.slice(0, first);
  const remainder = rest.slice(first + 1);
  for (const repo of [REPOSITORY, ACCEPTANCE_REPOSITORY]) {
    const prefix = `${repo}:`;
    if (remainder.startsWith(prefix)) {
      return { resource, repo, id: remainder.slice(prefix.length) };
    }
  }
  return null;
}

function githubIdText(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

async function ghApiJson(
  runner: CommandRunner,
  args: readonly string[],
  label: string,
): Promise<unknown> {
  const result = await runner.run("gh", args);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 300);
    throw new Error(`${label} gagal (kode ${String(result.code)}): ${detail}`);
  }
  return JSON.parse(result.stdout) as unknown;
}

async function collectGithub(
  runner: CommandRunner,
  installationId: string,
  now: string,
): Promise<GithubCollected> {
  const assets: InstallationAsset[] = [];
  const problems: string[] = [];
  const addGithubAsset = (input: {
    resource: string;
    repo: string;
    id: string;
    name: string;
    ownership: InventoryOwnership;
    function: string;
    consumers: InventoryConsumers;
    sizeBytes: number | null;
    status?: InstallationAsset["status"];
  }): void => {
    assets.push({
      id: `github:${input.resource}:${input.repo}:${input.id}`,
      kind: `github-${input.resource}`,
      scope: "github",
      name: input.name,
      location: githubLocation(input.resource, input.repo, input.id),
      owner: "github",
      ownership: input.ownership,
      function: input.function,
      consumers: input.consumers,
      label: installationId,
      installationId,
      sizeBytes: input.sizeBytes,
      checksum: null,
      status: input.status ?? "active",
      state: "present",
      verification: `GitHub API baca-saja ${now}`,
      cleanupAction:
        input.ownership === "project-exclusive"
          ? "Hapus melalui gh dengan autentikasi yang sesuai"
          : "Pertahankan objek bersama/di luar scope",
      ...timestampFields(now),
    });
  };

  try {
    const mainRepo = await ghApiJson(runner, ["api", `repos/${REPOSITORY}`], "Repositori utama");
    if (!isRecord(mainRepo) || mainRepo["id"] !== REPOSITORY_ID) {
      throw new Error(`ID repositori utama tidak cocok dengan ${String(REPOSITORY_ID)}`);
    }
  } catch (error) {
    return {
      collection: {
        scope: "github",
        status: "incomplete",
        reason: `GitHub tidak dapat diperiksa: ${errorMessage(error)}`,
        assets: [],
      },
    };
  }

  try {
    await ghApiJson(runner, ["api", `repos/${ACCEPTANCE_REPOSITORY}`], "Repositori acceptance");
  } catch (error) {
    problems.push(`Repositori acceptance tidak dapat diperiksa: ${errorMessage(error)}`);
  }

  for (const [repo, label] of [
    [REPOSITORY, "Repositori utama"],
    [ACCEPTANCE_REPOSITORY, "Repositori acceptance"],
  ] as const) {
    addGithubAsset({
      resource: "repository",
      repo,
      id: "repo",
      name: repo,
      ownership: "out-of-scope",
      function: `${label}; pertahankan riwayat Git, PR, dan bukti`,
      consumers: "both",
      sizeBytes: null,
    });
  }

  const repoForMain = REPOSITORY;
  try {
    const envs = await ghApiJson(
      runner,
      ["api", `repos/${repoForMain}/environments?per_page=100`],
      "Environment GitHub",
    );
    const envList =
      isRecord(envs) && isUnknownArray(envs["environments"]) ? envs["environments"] : [];
    for (const item of envList) {
      if (!isRecord(item) || typeof item["name"] !== "string") continue;
      const name = item["name"];
      const isPreview = /^preview-pr-[0-9]+$/.test(name);
      addGithubAsset({
        resource: "environment",
        repo: repoForMain,
        id: name,
        name,
        ownership: isPreview ? "project-exclusive" : "shared",
        function: isPreview
          ? "Environment deployment preview PR"
          : "Environment GitHub bersama/di luar scope",
        consumers: isPreview ? "preview" : "none",
        sizeBytes: null,
      });
    }
  } catch (error) {
    problems.push(`Daftar environment gagal: ${errorMessage(error)}`);
  }

  try {
    const artifacts = await ghApiJson(
      runner,
      ["api", `repos/${repoForMain}/actions/artifacts?per_page=100`],
      "Artefak GitHub",
    );
    const list =
      isRecord(artifacts) && isUnknownArray(artifacts["artifacts"]) ? artifacts["artifacts"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      const name = typeof item["name"] === "string" ? item["name"] : `artifact-${id}`;
      const size = typeof item["size_in_bytes"] === "number" ? item["size_in_bytes"] : null;
      addGithubAsset({
        resource: "artifact",
        repo: repoForMain,
        id,
        name,
        ownership: "project-exclusive",
        function: "Artefak CI repositori proyek",
        consumers: "both",
        sizeBytes: size,
      });
    }
  } catch (error) {
    problems.push(`Daftar artefak gagal: ${errorMessage(error)}`);
  }

  try {
    const caches = await ghApiJson(
      runner,
      ["api", `repos/${repoForMain}/actions/caches?per_page=100`],
      "Cache GitHub",
    );
    const list =
      isRecord(caches) && isUnknownArray(caches["actions_caches"]) ? caches["actions_caches"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      const key = typeof item["key"] === "string" ? item["key"] : `cache-${id}`;
      const size = typeof item["size_in_bytes"] === "number" ? item["size_in_bytes"] : null;
      addGithubAsset({
        resource: "cache",
        repo: repoForMain,
        id,
        name: key,
        ownership: "project-exclusive",
        function: "Cache CI repositori proyek",
        consumers: "both",
        sizeBytes: size,
      });
    }
  } catch (error) {
    problems.push(`Daftar cache gagal: ${errorMessage(error)}`);
  }

  for (const [commandLabel, resource, args] of [
    ["secret", "secret", ["secret", "list", "--repo", repoForMain, "--json", "name"]],
    ["variable", "variable", ["variable", "list", "--repo", repoForMain, "--json", "name"]],
  ] as const) {
    try {
      const list = await ghApiJson(runner, args, `Daftar ${commandLabel} GitHub`);
      if (!isUnknownArray(list)) throw new Error("format daftar tidak valid");
      for (const item of list) {
        if (!isRecord(item) || typeof item["name"] !== "string") continue;
        const name = item["name"];
        const projectScoped = /(gemastik|preview|nightly|staging|deploy)/i.test(name);
        addGithubAsset({
          resource,
          repo: repoForMain,
          id: name,
          name,
          ownership: projectScoped ? "project-exclusive" : "shared",
          function: projectScoped
            ? `${resource === "secret" ? "Secret" : "Variable"} GitHub khusus proyek`
            : `${resource === "secret" ? "Secret" : "Variable"} GitHub bersama/di luar scope`,
          consumers: projectScoped ? "both" : "none",
          sizeBytes: null,
        });
      }
    } catch (error) {
      problems.push(`Daftar ${commandLabel} gagal: ${errorMessage(error)}`);
    }
  }

  try {
    const runners = await ghApiJson(
      runner,
      ["api", `repos/${repoForMain}/actions/runners`],
      "Runner GitHub",
    );
    const list = isRecord(runners) && isUnknownArray(runners["runners"]) ? runners["runners"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      const name = typeof item["name"] === "string" ? item["name"] : `runner-${id}`;
      const labels = isUnknownArray(item["labels"])
        ? item["labels"]
            .map((entry) =>
              isRecord(entry) && typeof entry["name"] === "string" ? entry["name"] : "",
            )
            .join(",")
        : "";
      const projectScoped = /gemastik/i.test(name) || /gemastik/i.test(labels);
      addGithubAsset({
        resource: "runner",
        repo: repoForMain,
        id,
        name,
        ownership: projectScoped ? "project-exclusive" : "shared",
        function: projectScoped ? "Runner self-hosted proyek" : "Runner self-hosted bersama",
        consumers: projectScoped ? "both" : "none",
        sizeBytes: null,
      });
    }
  } catch (error) {
    problems.push(`Daftar runner gagal: ${errorMessage(error)}`);
  }

  try {
    const deployments = await ghApiJson(
      runner,
      ["api", `repos/${repoForMain}/deployments?per_page=100`],
      "Deployment GitHub",
    );
    if (isUnknownArray(deployments)) {
      for (const item of deployments) {
        if (!isRecord(item)) continue;
        const id = githubIdText(item["id"]);
        if (id === null) continue;
        const env =
          isRecord(item["environment"]) && typeof item["environment"]["name"] === "string"
            ? item["environment"]["name"]
            : "";
        if (!/^preview-pr-[0-9]+$/.test(env)) continue;
        if (
          assets.some((asset) => asset.location === githubLocation("deployment", repoForMain, id))
        ) {
          continue;
        }
        addGithubAsset({
          resource: "deployment",
          repo: repoForMain,
          id,
          name: `${env}#${id}`,
          ownership: "project-exclusive",
          function: "Deployment preview PR sementara",
          consumers: "preview",
          sizeBytes: null,
        });
      }
    }
  } catch (error) {
    problems.push(`Daftar deployment gagal: ${errorMessage(error)}`);
  }

  const acceptance = ACCEPTANCE_REPOSITORY;
  try {
    const envs = await ghApiJson(
      runner,
      ["api", `repos/${acceptance}/environments?per_page=100`],
      "Environment repositori acceptance",
    );
    const envList =
      isRecord(envs) && isUnknownArray(envs["environments"]) ? envs["environments"] : [];
    for (const item of envList) {
      if (!isRecord(item) || typeof item["name"] !== "string") continue;
      const name = item["name"];
      const isPreview = /^preview-pr-[0-9]+$/.test(name);
      addGithubAsset({
        resource: "environment",
        repo: acceptance,
        id: name,
        name,
        ownership: isPreview ? "project-exclusive" : "shared",
        function: isPreview
          ? "Environment deployment preview PR repositori acceptance"
          : "Environment repositori acceptance bersama/di luar scope",
        consumers: isPreview ? "preview" : "none",
        sizeBytes: null,
      });
    }
  } catch (error) {
    problems.push(`Environment repositori acceptance gagal: ${errorMessage(error)}`);
  }
  try {
    const artifacts = await ghApiJson(
      runner,
      ["api", `repos/${acceptance}/actions/artifacts?per_page=100`],
      "Artefak repositori acceptance",
    );
    const list =
      isRecord(artifacts) && isUnknownArray(artifacts["artifacts"]) ? artifacts["artifacts"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      addGithubAsset({
        resource: "artifact",
        repo: acceptance,
        id,
        name: typeof item["name"] === "string" ? item["name"] : `artifact-${id}`,
        ownership: "project-exclusive",
        function: "Artefak CI repositori acceptance",
        consumers: "both",
        sizeBytes: typeof item["size_in_bytes"] === "number" ? item["size_in_bytes"] : null,
      });
    }
  } catch (error) {
    problems.push(`Artefak repositori acceptance gagal: ${errorMessage(error)}`);
  }
  try {
    const caches = await ghApiJson(
      runner,
      ["api", `repos/${acceptance}/actions/caches?per_page=100`],
      "Cache repositori acceptance",
    );
    const list =
      isRecord(caches) && isUnknownArray(caches["actions_caches"]) ? caches["actions_caches"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      addGithubAsset({
        resource: "cache",
        repo: acceptance,
        id,
        name: typeof item["key"] === "string" ? item["key"] : `cache-${id}`,
        ownership: "project-exclusive",
        function: "Cache CI repositori acceptance",
        consumers: "both",
        sizeBytes: typeof item["size_in_bytes"] === "number" ? item["size_in_bytes"] : null,
      });
    }
  } catch (error) {
    problems.push(`Cache repositori acceptance gagal: ${errorMessage(error)}`);
  }
  for (const [commandLabel, resource, args] of [
    ["secret", "secret", ["secret", "list", "--repo", acceptance, "--json", "name"]],
    ["variable", "variable", ["variable", "list", "--repo", acceptance, "--json", "name"]],
  ] as const) {
    try {
      const list = await ghApiJson(runner, args, `Daftar ${commandLabel} repositori acceptance`);
      if (!isUnknownArray(list)) throw new Error("format daftar tidak valid");
      for (const item of list) {
        if (!isRecord(item) || typeof item["name"] !== "string") continue;
        const name = item["name"];
        const projectScoped = /(gemastik|acceptance|ci|preview|nightly|staging|deploy)/i.test(name);
        addGithubAsset({
          resource,
          repo: acceptance,
          id: name,
          name,
          ownership: projectScoped ? "project-exclusive" : "shared",
          function: projectScoped
            ? `${resource === "secret" ? "Secret" : "Variable"} khusus repositori acceptance`
            : `${resource === "secret" ? "Secret" : "Variable"} bersama/di luar scope`,
          consumers: projectScoped ? "both" : "none",
          sizeBytes: null,
        });
      }
    } catch (error) {
      problems.push(`Daftar ${commandLabel} repositori acceptance gagal: ${errorMessage(error)}`);
    }
  }
  try {
    const runners = await ghApiJson(
      runner,
      ["api", `repos/${acceptance}/actions/runners`],
      "Runner repositori acceptance",
    );
    const list = isRecord(runners) && isUnknownArray(runners["runners"]) ? runners["runners"] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const id = githubIdText(item["id"]);
      if (id === null) continue;
      const name = typeof item["name"] === "string" ? item["name"] : `runner-${id}`;
      const projectScoped = /gemastik|acceptance/i.test(name);
      addGithubAsset({
        resource: "runner",
        repo: acceptance,
        id,
        name,
        ownership: projectScoped ? "project-exclusive" : "shared",
        function: projectScoped
          ? "Runner self-hosted repositori acceptance"
          : "Runner self-hosted bersama",
        consumers: projectScoped ? "both" : "none",
        sizeBytes: null,
      });
    }
  } catch (error) {
    problems.push(`Runner repositori acceptance gagal: ${errorMessage(error)}`);
  }
  try {
    const deployments = await ghApiJson(
      runner,
      ["api", `repos/${acceptance}/deployments?per_page=100`],
      "Deployment repositori acceptance",
    );
    if (isUnknownArray(deployments)) {
      for (const item of deployments) {
        if (!isRecord(item)) continue;
        const id = githubIdText(item["id"]);
        if (id === null) continue;
        const env =
          isRecord(item["environment"]) && typeof item["environment"]["name"] === "string"
            ? item["environment"]["name"]
            : "";
        if (!/^preview-pr-[0-9]+$/.test(env)) continue;
        addGithubAsset({
          resource: "deployment",
          repo: acceptance,
          id,
          name: `${env}#${id}`,
          ownership: "project-exclusive",
          function: "Deployment preview PR repositori acceptance",
          consumers: "preview",
          sizeBytes: null,
        });
      }
    }
  } catch (error) {
    problems.push(`Deployment repositori acceptance gagal: ${errorMessage(error)}`);
  }

  return {
    collection: {
      scope: "github",
      status: problems.length === 0 ? "complete" : "incomplete",
      reason: problems.length === 0 ? null : problems.join("; "),
      assets,
    },
  };
}

function computeChanges(
  baseline: readonly InstallationAsset[],
  current: readonly InstallationAsset[],
): InventoryChange[] {
  const changes: InventoryChange[] = [];
  const baselineById = new Map(baseline.map((asset) => [asset.id, asset]));
  const currentById = new Map(current.map((asset) => [asset.id, asset]));
  for (const asset of current) {
    const previous = baselineById.get(asset.id);
    if (!previous) {
      changes.push({
        assetId: asset.id,
        name: asset.name,
        change: "added",
        from: null,
        to: asset.location,
        verification: asset.verification,
        sizeDeltaBytes: asset.sizeBytes,
      });
      continue;
    }
    if (previous.location !== asset.location) {
      changes.push({
        assetId: asset.id,
        name: asset.name,
        change: "moved",
        from: previous.location,
        to: asset.location,
        verification: asset.verification,
        sizeDeltaBytes:
          asset.sizeBytes !== null && previous.sizeBytes !== null
            ? asset.sizeBytes - previous.sizeBytes
            : null,
      });
    }
    if (previous.ownership !== "shared" && asset.ownership === "shared") {
      changes.push({
        assetId: asset.id,
        name: asset.name,
        change: "shared",
        from: previous.ownership,
        to: asset.ownership,
        verification: asset.verification,
        sizeDeltaBytes: null,
      });
    } else if (
      previous.ownership !== asset.ownership ||
      previous.status !== asset.status ||
      previous.state !== asset.state ||
      previous.sizeBytes !== asset.sizeBytes
    ) {
      changes.push({
        assetId: asset.id,
        name: asset.name,
        change: "changed",
        from: `${previous.ownership}/${previous.status}/${previous.state}`,
        to: `${asset.ownership}/${asset.status}/${asset.state}`,
        verification: asset.verification,
        sizeDeltaBytes:
          asset.sizeBytes !== null && previous.sizeBytes !== null
            ? asset.sizeBytes - previous.sizeBytes
            : null,
      });
    }
  }
  for (const previous of baseline) {
    if (!currentById.has(previous.id)) {
      changes.push({
        assetId: previous.id,
        name: previous.name,
        change: "removed",
        from: previous.location,
        to: null,
        verification: "Tidak lagi ditemukan pada snapshot terbaru",
        sizeDeltaBytes: previous.sizeBytes === null ? null : -previous.sizeBytes,
      });
    }
  }
  return changes;
}

function buildRemainingWork(assets: readonly InstallationAsset[]): RemainingWorkItem[] {
  const items: RemainingWorkItem[] = [];
  for (const asset of assets) {
    if (asset.ownership === "shared") {
      items.push({
        name: asset.name,
        location: asset.location,
        ownership: "shared",
        risk: "Dipakai bersama; menghapus dapat mengganggu pihak lain",
        owner: asset.owner,
        nextAction: "Pertahankan; tinjau ulang kepemilikan secara berkala",
        due: null,
      });
    } else if (asset.ownership === "out-of-scope") {
      items.push({
        name: asset.name,
        location: asset.location,
        ownership: "out-of-scope",
        risk: "Di luar izin proyek; memerlukan tindakan administrator",
        owner: asset.owner,
        nextAction: asset.cleanupAction,
        due: null,
      });
    } else if (asset.ownership === "unknown" && asset.state !== "absent") {
      items.push({
        name: asset.name,
        location: asset.location,
        ownership: "unknown",
        risk: "Kepemilikan belum terbukti",
        owner: asset.owner,
        nextAction: asset.cleanupAction,
        due: null,
      });
    }
  }
  return items;
}

export async function collectInventory(options: CollectOptions): Promise<CollectedState> {
  const now = nowIso(options.now);
  const scopes = options.scopes.length > 0 ? [...options.scopes] : [...ALL_SCOPES];
  const remoteScopes = scopes.filter((scope) =>
    ["server", "system", "docker", "ai-plane"].includes(scope),
  );
  let observation: RemoteObservation | null = null;
  let observationError: string | null = null;
  if (remoteScopes.length > 0) {
    try {
      observation = await options.hostImpl.probe({ scopes: remoteScopes, now });
    } catch (error) {
      observationError = errorMessage(error);
    }
  }

  let inventory: InstallationInventory | null = null;
  let inventorySource: CollectedState["inventorySource"] = "missing";
  let installationId = options.installationId ?? "";
  if (observation?.installationFilePresent && observation.installation !== null) {
    try {
      const validated = validateInstallationInventory(observation.installation);
      inventory = validated;
      inventorySource = "server";
      installationId = validated.installationId;
    } catch (error) {
      observationError = observationError
        ? `${observationError}; inventaris server rusak: ${errorMessage(error)}`
        : `inventaris server rusak: ${errorMessage(error)}`;
    }
  }
  if (!inventory && installationId.length > 0) {
    try {
      validateInstallationId(installationId);
      const laptopCopy = loadLaptopInventoryCopy(options.layout, installationId);
      if (laptopCopy) {
        inventory = laptopCopy;
        inventorySource = "laptop";
      }
    } catch {}
  }
  if (!inventory) {
    const idFromOption = options.installationId;
    if (idFromOption) {
      try {
        const copy = loadLaptopInventoryCopy(options.layout, idFromOption);
        if (copy) {
          inventory = copy;
          inventorySource = "laptop";
          installationId = copy.installationId;
        }
      } catch {}
    }
  }
  if (!installationId) {
    installationId =
      observation?.installation &&
      isRecord(observation.installation) &&
      typeof observation.installation["installationId"] === "string"
        ? observation.installation["installationId"]
        : "unknown";
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(installationId)) {
    installationId = "unknown";
  }
  if (inventory && inventory.installationId !== installationId) {
    installationId = inventory.installationId;
  }
  if (observation && inventory) {
    const cacheRoots = inventoryCacheRootCandidates(inventory);
    if (cacheRoots.length > 1) {
      observation.errors.push(
        `Inventaris memuat lebih dari satu root cache: ${cacheRoots.join(", ")}`,
      );
    } else if (cacheRoots[0] && isSafeRemoteCacheRoot(cacheRoots[0], observation)) {
      observation.layout = {
        ...observation.layout,
        cache: cacheRoots[0],
      };
    }
  }

  const collections: ScopeCollection[] = [];
  const allAssets: InstallationAsset[] = [];
  let activeSlot: ActiveSlotState = { locked: false, lockOwner: null, activeSessions: [] };

  const remoteIncompleteReason = (scope: DecommissionScope): string | null => {
    if (remoteScopes.length > 0 && observation === null) {
      return `Host tidak dapat dijangkau: ${observationError ?? "tidak diketahui"}`;
    }
    if (observation && observation.errors.length > 0) {
      return `Pemeriksaan host melaporkan kesalahan: ${observation.errors.join("; ")}`;
    }
    if (scope === "server" || scope === "system" || scope === "docker" || scope === "ai-plane") {
      if (
        scope === "server" &&
        observation &&
        !observation.installationFilePresent &&
        !options.allowRemovedServer &&
        inventorySource !== "laptop"
      ) {
        return "Inventaris instalasi server tidak ditemukan";
      }
    }
    return null;
  };

  if (remoteScopes.length > 0) {
    if (observation) {
      const rawSlot: Partial<ActiveSlotState> = observation.activeSlot;
      activeSlot = {
        locked: rawSlot.locked === true,
        lockOwner: typeof rawSlot.lockOwner === "string" ? rawSlot.lockOwner : null,
        lockRunKey: typeof rawSlot.lockRunKey === "string" ? rawSlot.lockRunKey : null,
        lockExpiresAt: typeof rawSlot.lockExpiresAt === "string" ? rawSlot.lockExpiresAt : null,
        lockMaintenance: rawSlot.lockMaintenance === true,
        activeSessions: Array.isArray(rawSlot.activeSessions) ? [...rawSlot.activeSessions] : [],
      };
      const serverAssets = observedServerAssets(observation, inventory, installationId, now);
      const legacy = observedLegacyAssets(observation, inventory, now);
      const dockerAssets = observedDockerAssets(observation, inventory, installationId, now);
      for (const scope of remoteScopes) {
        let assets: InstallationAsset[] = [];
        if (scope === "server") assets = [...serverAssets, ...legacy.server];
        else if (scope === "system") assets = legacy.system;
        else if (scope === "docker") assets = dockerAssets.docker;
        else if (scope === "ai-plane") assets = dockerAssets.aiPlane;
        const seen = new Set<string>();
        assets = assets.filter((asset) => {
          if (seen.has(asset.id)) return false;
          seen.add(asset.id);
          return true;
        });
        const reason = remoteIncompleteReason(scope);
        collections.push({
          scope,
          status: reason ? "incomplete" : "complete",
          reason,
          assets,
        });
        allAssets.push(...assets);
      }
    } else {
      for (const scope of remoteScopes) {
        collections.push({
          scope,
          status: "incomplete",
          reason: remoteIncompleteReason(scope),
          assets: [],
        });
      }
    }
  }

  if (scopes.includes("laptop")) {
    try {
      const laptopAssets = collectLaptopAssets(
        options.layout,
        inventory,
        installationId,
        now,
        options.repoRoot ?? process.cwd(),
      );
      collections.push({ scope: "laptop", status: "complete", reason: null, assets: laptopAssets });
      allAssets.push(...laptopAssets);
    } catch (error) {
      collections.push({
        scope: "laptop",
        status: "incomplete",
        reason: `Pemeriksaan laptop gagal: ${errorMessage(error)}`,
        assets: [],
      });
    }
  }

  if (scopes.includes("github")) {
    const github = await collectGithub(options.runner, installationId, now);
    collections.push(github.collection);
    allAssets.push(...github.collection.assets);
  }

  const sortedAssets = [...allAssets].sort(compareAssets);
  const scopeReports: ScopeReport[] = sortScopeReports(
    collections.map((collection) => ({
      scope: collection.scope,
      status: collection.status,
      reason: collection.reason,
      checkedAt: now,
    })),
  );
  const hostIdentity = {
    hostname: observation?.hostname ?? os.hostname(),
    uid: observation?.uid ?? -1,
    user: observation?.user ?? os.userInfo().username,
  };
  const releaseSha = inventory?.releaseSha ?? "unknown";
  const changes = options.baselineAssets
    ? computeChanges(options.baselineAssets, sortedAssets)
    : [];
  const remainingWork = buildRemainingWork(sortedAssets);
  const snapshot: InventorySnapshot = {
    schemaVersion: 1,
    kind: "gemastik-inventory-snapshot",
    generatedAt: now,
    host: options.host,
    installationId,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    releaseSha,
    scopes: scopeReports,
    assets: sortedAssets,
    changes,
    remainingWork,
    accessRecords: [],
    operationalGuide: [],
    totals: computeTotals(sortedAssets),
  };

  return {
    hostAlias: options.host,
    installationId,
    hostIdentity,
    releaseSha,
    inventory,
    inventorySource,
    scopes: collections,
    activeSlot,
    observation,
    observationError,
    now,
    snapshot,
  };
}

export function computeSnapshotDigest(snapshot: InventorySnapshot): string {
  return stableDigest({
    schemaVersion: snapshot.schemaVersion,
    installationId: snapshot.installationId,
    repository: snapshot.repository,
    repositoryId: snapshot.repositoryId,
    releaseSha: snapshot.releaseSha,
    scopes: [...snapshot.scopes]
      .sort((a, b) => a.scope.localeCompare(b.scope))
      .map((scope) => ({
        scope: scope.scope,
        status: scope.status,
        reason: scope.reason,
      })),
    assets: [...snapshot.assets]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((asset) => ({
        id: asset.id,
        kind: asset.kind,
        scope: asset.scope,
        name: asset.name,
        location: asset.location,
        owner: asset.owner,
        ownership: asset.ownership,
        consumers: asset.consumers,
        label: asset.label,
        installationId: asset.installationId,
        sizeBytes: asset.sizeBytes,
        checksum: asset.checksum,
        status: asset.status,
        state: asset.state,
      })),
  });
}

function actionKindForAsset(asset: InstallationAsset): {
  kind: string;
  target: string;
  requiresAuth: boolean;
} | null {
  switch (asset.kind) {
    case "systemd-unit":
      return { kind: "stop-disable-unit", target: asset.name, requiresAuth: false };
    case "process":
      return { kind: "stop-process", target: asset.location, requiresAuth: false };
    case "vm":
      return { kind: "stop-vm", target: asset.location, requiresAuth: false };
    case "docker-container": {
      const id = parseDockerAssetId(asset.location, asset.id);
      return id ? { kind: "docker-remove-container", target: id, requiresAuth: false } : null;
    }
    case "docker-image": {
      const id = parseDockerAssetId(asset.location, asset.id);
      return id ? { kind: "docker-remove-image", target: id, requiresAuth: false } : null;
    }
    case "docker-volume": {
      const id = parseDockerAssetId(asset.location, asset.id);
      return id ? { kind: "docker-remove-volume", target: id, requiresAuth: false } : null;
    }
    case "docker-network": {
      const id = parseDockerAssetId(asset.location, asset.id);
      return id ? { kind: "docker-remove-network", target: id, requiresAuth: false } : null;
    }
    case "ai-plane-data": {
      if (asset.location.startsWith("docker:")) {
        const id = parseDockerAssetId(asset.location, asset.id);
        return id ? { kind: "docker-remove-volume", target: id, requiresAuth: false } : null;
      }
      return { kind: "remove-path", target: asset.location, requiresAuth: false };
    }
    case "symlink":
      return { kind: "remove-symlink", target: asset.location, requiresAuth: false };
    default:
      break;
  }
  if (asset.kind.startsWith("github-")) {
    const resource = asset.kind.slice("github-".length);
    if (resource === "deployment") {
      return { kind: "github-deactivate-deployment", target: asset.location, requiresAuth: true };
    }
    const allowed = new Set(["environment", "artifact", "cache", "secret", "variable", "runner"]);
    if (!allowed.has(resource)) return null;
    return { kind: `github-remove-${resource}`, target: asset.location, requiresAuth: true };
  }
  if (asset.state === "symlink") {
    return { kind: "remove-symlink", target: asset.location, requiresAuth: false };
  }
  return { kind: "remove-path", target: asset.location, requiresAuth: false };
}

const ACTION_RANK: Record<string, number> = {
  "stop-disable-unit": 10,
  "stop-process": 20,
  "stop-vm": 25,
  "docker-remove-container": 30,
  "docker-remove-volume": 35,
  "docker-remove-network": 36,
  "docker-remove-image": 40,
  "remove-symlink": 45,
  "remove-path": 50,
  "github-deactivate-deployment": 60,
  "github-remove-runner": 61,
  "github-remove-environment": 62,
  "github-remove-secret": 63,
  "github-remove-variable": 64,
  "github-remove-artifact": 65,
  "github-remove-cache": 66,
};

const ALLOWED_ACTION_KINDS = new Set(Object.keys(ACTION_RANK));

export function buildDecommissionPlan(
  collected: CollectedState,
  options: {
    host: string;
    scopes: readonly DecommissionScope[];
    now: () => Date;
    ttlMs?: number | undefined;
  },
): DecommissionPlan {
  if (!collected.inventory) {
    throw new Error(
      "Inventaris instalasi tidak tersedia di server maupun salinan laptop; rencana ditolak",
    );
  }
  if (collected.installationId === "unknown") {
    throw new Error("ID instalasi tidak diketahui; rencana ditolak");
  }
  const nowDate = options.now();
  const createdAt = nowDate.toISOString();
  const expiresAt = new Date(nowDate.getTime() + (options.ttlMs ?? PLAN_TTL_MS)).toISOString();
  const scopeSet = new Set(options.scopes);
  const actions: DecommissionAction[] = [];
  const exclusions: DecommissionExclusion[] = [];
  const actionByKey = new Map<string, DecommissionAction>();

  const addExclusion = (asset: InstallationAsset, reason: string, requiresAdmin: boolean): void => {
    exclusions.push({
      id: asset.id,
      kind: asset.kind,
      target: asset.location,
      owner: asset.owner,
      ownership: asset.ownership,
      reason,
      requiresAdmin,
      scope: asset.scope,
    });
  };

  for (const asset of collected.snapshot.assets) {
    if (!scopeSet.has(asset.scope)) continue;
    if (asset.ownership === "shared") {
      addExclusion(asset, "Aset bersama; dipertahankan", false);
      continue;
    }
    if (asset.ownership === "out-of-scope") {
      addExclusion(asset, asset.cleanupAction, true);
      continue;
    }
    if (asset.ownership === "unknown") {
      addExclusion(asset, "Kepemilikan belum terbukti; perlu verifikasi", false);
      continue;
    }
    if (asset.scope === "system") {
      addExclusion(asset, "Temuan sistem administrator; bukan target decommission", true);
      continue;
    }
    if (asset.owner === "root" || asset.owner === "administrator") {
      addExclusion(asset, "Dimiliki root/administrator; perlu tindakan administrator", true);
      continue;
    }
    if (asset.state === "absent") continue;
    if (
      collected.observation &&
      asset.scope === "server" &&
      normalizeRemotePath(asset.location) ===
        normalizeRemotePath(collected.observation.layout.installationFile)
    ) {
      continue;
    }
    const mapped = actionKindForAsset(asset);
    if (!mapped) {
      addExclusion(asset, "Jenis aset belum didukung untuk penghapusan otomatis", false);
      continue;
    }
    if (mapped.requiresAuth && asset.scope !== "github") {
      addExclusion(asset, "Aksi memerlukan autentikasi eksternal", false);
      continue;
    }
    const key = normalizeActionKey(mapped.kind, mapped.target);
    if (actionByKey.has(key)) continue;
    const action: DecommissionAction = {
      id: actionIdFor(mapped.kind, mapped.target),
      kind: mapped.kind,
      target: mapped.target,
      owner: asset.owner,
      reason: `${asset.function}; konsumen: ${asset.consumers}`,
      estimatedBytes: asset.sizeBytes ?? 0,
      dependencies: [],
      requiresAdmin: false,
      requiresAuth: mapped.requiresAuth,
      excluded: false,
      scope: asset.scope,
      assetId: asset.id,
      ownership: asset.ownership,
    };
    actionByKey.set(key, action);
    actions.push(action);
  }

  const unitActions = actions.filter((action) => action.kind === "stop-disable-unit");
  const dockerContainers = actions.filter((action) => action.kind === "docker-remove-container");
  for (const action of actions) {
    const deps = new Set<string>();
    if (
      action.scope === "server" &&
      action.kind !== "stop-disable-unit" &&
      action.kind !== "stop-process"
    ) {
      for (const unit of unitActions) deps.add(unit.id);
    }
    if (
      action.kind === "docker-remove-volume" ||
      action.kind === "docker-remove-network" ||
      action.kind === "docker-remove-image"
    ) {
      for (const container of dockerContainers) deps.add(container.id);
    }
    action.dependencies = [...deps].filter((id) => id !== action.id).sort();
  }

  const statePath = collected.observation?.layout.state;
  const stateCleanup = statePath
    ? actionByKey.get(normalizeActionKey("remove-path", statePath))
    : undefined;
  if (
    scopeSet.has("server") &&
    collected.inventorySource === "server" &&
    collected.observation?.layout.installationFile
  ) {
    const inventoryFile = normalizeRemotePath(collected.observation.layout.installationFile);
    const finalKey = normalizeActionKey("remove-path", inventoryFile);
    if (!actionByKey.has(finalKey)) {
      const installationEntry = observedPathMap(collected.observation).get(inventoryFile);
      const serverDeps = actions
        .filter((action) => action.scope === "server" && action !== stateCleanup)
        .map((action) => action.id)
        .sort();
      const finalAction: DecommissionAction = {
        id: actionIdFor("remove-path", inventoryFile),
        kind: "remove-path",
        target: inventoryFile,
        owner: collected.hostIdentity.user,
        reason: "Hapus inventaris server paling akhir setelah seluruh aset server dibersihkan",
        estimatedBytes: installationEntry?.sizeBytes ?? 0,
        dependencies: serverDeps,
        requiresAdmin: false,
        requiresAuth: false,
        excluded: false,
        scope: "server",
        assetId: null,
        ownership: "project-exclusive",
      };
      actionByKey.set(finalKey, finalAction);
      actions.push(finalAction);
    }
  }
  if (stateCleanup) {
    stateCleanup.dependencies = actions
      .filter((action) => action !== stateCleanup)
      .map((action) => action.id)
      .sort();
  }

  const isFinalInventoryAction = (action: DecommissionAction): boolean =>
    action.kind === "remove-path" &&
    action.assetId === null &&
    action.reason.includes("paling akhir");
  actions.sort((left, right) => {
    if (left === stateCleanup || right === stateCleanup) {
      return left === stateCleanup ? 1 : -1;
    }
    const leftFinal = isFinalInventoryAction(left);
    const rightFinal = isFinalInventoryAction(right);
    if (leftFinal !== rightFinal) return leftFinal ? 1 : -1;
    const rank = (ACTION_RANK[left.kind] ?? 50) - (ACTION_RANK[right.kind] ?? 50);
    if (rank !== 0) return rank;
    return normalizeActionKey(left.kind, left.target).localeCompare(
      normalizeActionKey(right.kind, right.target),
    );
  });
  exclusions.sort((left, right) => left.target.localeCompare(right.target));

  const inventoryDigest = stableDigest(collected.inventory);
  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    kind: PLAN_KIND,
    installationId: collected.installationId,
    host: options.host,
    hostname: collected.hostIdentity.hostname,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    account: { uid: collected.hostIdentity.uid, user: collected.hostIdentity.user },
    scopes: [...options.scopes],
    createdAt,
    expiresAt,
    snapshotDigest: computeSnapshotDigest(collected.snapshot),
    inventoryDigest,
    actions,
    exclusions,
  };
}

function isInventoryOwnershipValue(value: unknown): value is InventoryOwnership {
  return (
    value === "project-exclusive" ||
    value === "shared" ||
    value === "out-of-scope" ||
    value === "unknown"
  );
}

function requireNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  message: string,
): string {
  const field = record[key];
  if (typeof field !== "string" || field.length === 0) throw new Error(message);
  return field;
}

function requireBooleanField(
  record: Record<string, unknown>,
  key: string,
  message: string,
): boolean {
  const field = record[key];
  if (typeof field !== "boolean") throw new Error(message);
  return field;
}

function requirePlanDate(record: Record<string, unknown>, key: string): string {
  const raw = record[key];
  if (typeof raw !== "string" || Number.isNaN(Date.parse(raw))) {
    throw new Error(`Waktu rencana ${key} tidak valid`);
  }
  return raw;
}

function requireDigest(record: Record<string, unknown>, key: string): string {
  const raw = record[key];
  if (typeof raw !== "string" || !/^[0-9a-f]{64}$/.test(raw)) {
    throw new Error(`Digest rencana ${key} tidak valid`);
  }
  return raw;
}

function validateActionValue(value: unknown): DecommissionAction {
  if (!isRecord(value)) throw new Error("Aksi rencana tidak valid");
  for (const key of Object.keys(value)) {
    if (isSensitivePlanKey(key)) {
      throw new Error(`Rencana memuat field perintah terlarang: ${key}`);
    }
  }
  const id = requireNonEmptyString(value, "id", "Field aksi id tidak valid");
  const kind = requireNonEmptyString(value, "kind", "Field aksi kind tidak valid");
  const target = requireNonEmptyString(value, "target", "Field aksi target tidak valid");
  const owner = requireNonEmptyString(value, "owner", "Field aksi owner tidak valid");
  const reason = requireNonEmptyString(value, "reason", "Field aksi reason tidak valid");
  if (!ALLOWED_ACTION_KINDS.has(kind)) {
    throw new Error(`Jenis aksi rencana tidak diizinkan: ${kind}`);
  }
  if (/[\0\r\n]/.test(target)) throw new Error("Target aksi memuat karakter terlarang");
  const estimatedBytes = value["estimatedBytes"];
  if (typeof estimatedBytes !== "number" || !Number.isFinite(estimatedBytes)) {
    throw new Error("estimatedBytes aksi tidak valid");
  }
  const rawDependencies = value["dependencies"];
  const excluded = value["excluded"];
  if (!isUnknownArray(rawDependencies) || typeof excluded !== "boolean") {
    throw new Error("Dependensi atau penanda excluded aksi tidak valid");
  }
  const dependencies: string[] = [];
  for (const dependency of rawDependencies) {
    if (typeof dependency !== "string") throw new Error("Dependensi aksi tidak valid");
    dependencies.push(dependency);
  }
  const requiresAdmin = requireBooleanField(
    value,
    "requiresAdmin",
    "Field aksi requiresAdmin tidak valid",
  );
  const requiresAuth = requireBooleanField(
    value,
    "requiresAuth",
    "Field aksi requiresAuth tidak valid",
  );
  const scope = value["scope"];
  if (!isDecommissionScope(scope)) {
    throw new Error("Scope aksi tidak valid");
  }
  const assetId = value["assetId"];
  if (assetId !== null && typeof assetId !== "string") {
    throw new Error("assetId aksi tidak valid");
  }
  const rawOwnership = value["ownership"];
  let ownership: InventoryOwnership | null;
  if (rawOwnership === null) ownership = null;
  else if (isInventoryOwnershipValue(rawOwnership)) ownership = rawOwnership;
  else throw new Error("Kepemilikan aksi tidak valid");
  return {
    id,
    kind,
    target,
    owner,
    reason,
    estimatedBytes,
    dependencies,
    requiresAdmin,
    requiresAuth,
    excluded,
    scope,
    assetId,
    ownership,
  };
}

function validateExclusionValue(value: unknown): DecommissionExclusion {
  if (!isRecord(value)) throw new Error("Pengecualian rencana tidak valid");
  for (const key of Object.keys(value)) {
    if (isSensitivePlanKey(key)) throw new Error(`Pengecualian memuat field terlarang: ${key}`);
  }
  const id = requireNonEmptyString(value, "id", "Field pengecualian id tidak valid");
  const kind = requireNonEmptyString(value, "kind", "Field pengecualian kind tidak valid");
  const target = requireNonEmptyString(value, "target", "Field pengecualian target tidak valid");
  const owner = requireNonEmptyString(value, "owner", "Field pengecualian owner tidak valid");
  const reason = requireNonEmptyString(value, "reason", "Field pengecualian reason tidak valid");
  const scope = value["scope"];
  if (!isDecommissionScope(scope)) {
    throw new Error("Scope pengecualian tidak valid");
  }
  const ownership = value["ownership"];
  if (!isInventoryOwnershipValue(ownership)) {
    throw new Error("Kepemilikan pengecualian tidak valid");
  }
  const requiresAdmin = value["requiresAdmin"];
  if (typeof requiresAdmin !== "boolean") {
    throw new Error("requiresAdmin pengecualian tidak valid");
  }
  return { id, kind, target, owner, ownership, reason, requiresAdmin, scope };
}

export function validateDecommissionPlan(value: unknown): DecommissionPlan {
  if (!isRecord(value)) throw new Error("Rencana decommission tidak valid");
  for (const key of Object.keys(value)) {
    if (isSensitivePlanKey(key)) {
      throw new Error(`Rencana memuat field perintah terlarang: ${key}`);
    }
  }
  if (value["schemaVersion"] !== PLAN_SCHEMA_VERSION || value["kind"] !== PLAN_KIND) {
    throw new Error("Versi atau jenis rencana tidak didukung");
  }
  assertNoSecrets(value, "rencana");
  const installationId = value["installationId"];
  if (typeof installationId !== "string") throw new Error("ID instalasi rencana tidak valid");
  validateInstallationId(installationId);
  const host = value["host"];
  if (typeof host !== "string" || host.length === 0) {
    throw new Error("Host rencana tidak valid");
  }
  const hostname = value["hostname"];
  if (hostname !== undefined && (typeof hostname !== "string" || hostname.length === 0)) {
    throw new Error("Hostname rencana tidak valid");
  }
  if (value["repository"] !== REPOSITORY || value["repositoryId"] !== REPOSITORY_ID) {
    throw new Error("Repositori rencana tidak cocok");
  }
  const account = value["account"];
  if (!isRecord(account)) {
    throw new Error("Akun rencana tidak valid");
  }
  const accountUid = account["uid"];
  const accountUser = account["user"];
  if (typeof accountUid !== "number" || typeof accountUser !== "string") {
    throw new Error("Akun rencana tidak valid");
  }
  if (!isUnknownArray(value["scopes"])) throw new Error("Scope rencana tidak valid");
  const scopes: DecommissionScope[] = [];
  for (const scope of value["scopes"]) {
    if (!isDecommissionScope(scope)) {
      throw new Error("Scope rencana tidak dikenal");
    }
    scopes.push(scope);
  }
  if (scopes.length === 0) throw new Error("Scope rencana minimal satu");
  if (new Set(scopes).size !== scopes.length) {
    throw new Error("Scope rencana tidak boleh duplikat");
  }
  const createdAt = requirePlanDate(value, "createdAt");
  const expiresAt = requirePlanDate(value, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(createdAt)) {
    throw new Error("Masa berlaku rencana tidak valid");
  }
  if (Date.parse(expiresAt) - Date.parse(createdAt) > PLAN_TTL_MS + 5 * 60 * 1000) {
    throw new Error("Masa berlaku rencana melebihi batas 24 jam");
  }
  const snapshotDigest = requireDigest(value, "snapshotDigest");
  const inventoryDigest = requireDigest(value, "inventoryDigest");
  if (!isUnknownArray(value["actions"]) || !isUnknownArray(value["exclusions"])) {
    throw new Error("Daftar aksi atau pengecualian rencana tidak valid");
  }
  const actionsRaw: unknown[] = value["actions"];
  const exclusionsRaw: unknown[] = value["exclusions"];
  const actions = actionsRaw.map((action) => validateActionValue(action));
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const action of actions) {
    if (seenIds.has(action.id)) throw new Error(`ID aksi rencana duplikat: ${action.id}`);
    seenIds.add(action.id);
    const key = normalizeActionKey(action.kind, action.target);
    if (seenKeys.has(key)) {
      throw new Error(`Target aksi rencana duplikat: ${action.kind} ${action.target}`);
    }
    seenKeys.add(key);
  }
  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    kind: PLAN_KIND,
    installationId,
    host,
    ...(typeof hostname === "string" ? { hostname } : {}),
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    account: { uid: accountUid, user: accountUser },
    scopes,
    createdAt,
    expiresAt,
    snapshotDigest,
    inventoryDigest,
    actions,
    exclusions: exclusionsRaw.map((exclusion) => validateExclusionValue(exclusion)),
  };
}

export function readPlanFile(file: string): DecommissionPlan {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  return validateDecommissionPlan(raw);
}

export function writePlanFile(file: string, plan: DecommissionPlan): void {
  assertNoSecrets(plan, "rencana");
  atomicWriteJson(file, plan, 0o600);
}

function planBaselineFile(layout: HostLayout, installationId: string): string {
  return path.join(layout.installationReportDir(installationId), "reviewed-plan.json");
}

export function savePlanBaseline(layout: HostLayout, plan: DecommissionPlan): string {
  const validated = validateDecommissionPlan(plan);
  const file = planBaselineFile(layout, validated.installationId);
  atomicWriteJson(
    file,
    {
      schemaVersion: 1,
      installationId: validated.installationId,
      planDigest: stableDigest(validated),
      plan: validated,
    },
    0o600,
  );
  return file;
}

function validatePlanBaseline(layout: HostLayout, plan: DecommissionPlan): void {
  const file = planBaselineFile(layout, plan.installationId);
  if (!existsSync(file)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Baseline rencana tidak dapat dibaca: ${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error("Baseline rencana rusak");
  if (parsed["installationId"] !== plan.installationId) {
    throw new Error("Baseline rencana berasal dari instalasi lain");
  }
  const storedPlan = validateDecommissionPlan(parsed["plan"]);
  const storedDigest = stableDigest(storedPlan);
  if (parsed["planDigest"] !== storedDigest || storedDigest !== stableDigest(plan)) {
    throw new Error("Integritas rencana berubah sejak disimpan; buat rencana baru");
  }
}

interface RemoteAllowedRoot {
  root: string;
  allowExact: boolean;
}

function remoteAllowedRoots(obs: RemoteObservation): RemoteAllowedRoot[] {
  const roots: RemoteAllowedRoot[] = [
    { root: normalizeRemotePath(obs.layout.installRoot), allowExact: false },
    { root: normalizeRemotePath(obs.layout.systemdUser), allowExact: false },
    { root: normalizeRemotePath(obs.layout.runtimeRoot), allowExact: false },
  ];
  const cacheRoot = observationCacheRoot(obs);
  if (cacheRoot !== null && !roots.some((entry) => entry.root === cacheRoot)) {
    roots.push({ root: cacheRoot, allowExact: true });
  }
  return roots;
}

function splitRemotePath(value: string): string[] {
  return value.split("/").filter((part) => part.length > 0);
}

function ancestorPaths(root: string, target: string): string[] {
  const rootParts = splitRemotePath(root);
  const targetParts = splitRemotePath(target);
  if (rootParts.length >= targetParts.length) return [];
  const ancestors: string[] = [];
  for (let index = rootParts.length; index < targetParts.length; index += 1) {
    ancestors.push(`/${targetParts.slice(0, index).join("/")}`);
  }
  return ancestors;
}

function remotePathAllowed(root: string, target: string, allowExact = false): boolean {
  const normalizedRoot = normalizeRemotePath(root);
  const normalizedTarget = normalizeRemotePath(target);
  if (normalizedTarget === normalizedRoot) return allowExact;
  return (
    path.posix.relative(normalizedRoot, normalizedTarget).split("/")[0] !== ".." &&
    !path.posix.isAbsolute(path.posix.relative(normalizedRoot, normalizedTarget))
  );
}

function validateRemoteActionTarget(action: DecommissionAction, obs: RemoteObservation): void {
  if (/[\0\r\n]/.test(action.target)) throw new Error("Target aksi memuat karakter terlarang");
  if (action.kind === "stop-disable-unit") {
    if (!/^gemastik-[A-Za-z0-9_.@-]+\.(service|socket|timer)$/.test(action.target)) {
      throw new Error(`Nama unit tidak diizinkan: ${action.target}`);
    }
    return;
  }
  if (action.kind === "stop-process" || action.kind === "stop-vm") {
    if (action.kind === "stop-process" || action.target.startsWith("/proc/")) {
      if (!/^\/proc\/[1-9][0-9]*$/.test(action.target)) {
        throw new Error(`Target proses tidak valid: ${action.target}`);
      }
      return;
    }
  }
  if (action.kind.startsWith("docker-")) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(action.target)) {
      throw new Error(`Target Docker tidak valid: ${action.target}`);
    }
    return;
  }
  if (action.kind !== "remove-path" && action.kind !== "remove-symlink") {
    throw new Error(`Jenis aksi tidak dapat divalidasi untuk host: ${action.kind}`);
  }
  if (!action.target.startsWith("/")) throw new Error("Path remote wajib absolut");
  if (action.target.split("/").includes("..")) throw new Error("Path remote mengandung ..");
  const normalized = normalizeRemotePath(action.target);
  if (normalized !== action.target) throw new Error("Path remote tidak kanonis");
  const roots = remoteAllowedRoots(obs);
  const matchingRoots = roots
    .filter((entry) => remotePathAllowed(entry.root, normalized, entry.allowExact))
    .sort((left, right) => right.root.length - left.root.length);
  if (matchingRoots.length === 0) {
    throw new Error(`Path keluar dari root yang diizinkan: ${normalized}`);
  }
  const pathMap = observedPathMap(obs);
  const containingRoot = matchingRoots[0]?.root;
  if (containingRoot) {
    for (const ancestor of ancestorPaths(containingRoot, normalized)) {
      const entry = pathMap.get(ancestor);
      if (entry?.type === "symlink") {
        throw new Error(`Path melewati symlink: ${ancestor}`);
      }
      if (entry?.isMount) throw new Error(`Path melewati mount asing: ${ancestor}`);
    }
  }
  const targetEntry = pathMap.get(normalized);
  if (targetEntry?.isMount) throw new Error(`Target adalah mount asing: ${normalized}`);
  if (action.kind === "remove-path" && targetEntry?.type === "symlink") {
    throw new Error(`Target symlink ditolak untuk remove-path: ${normalized}`);
  }
  if (action.kind === "remove-symlink" && targetEntry && targetEntry.type !== "symlink") {
    throw new Error(`Target bukan symlink: ${normalized}`);
  }
}

const LAPTOP_PROTECTED_DIRS = [".ssh", ".config", path.join(".local", "share", "mkcert")] as const;

function validateLaptopTarget(
  action: DecommissionAction,
  layout: HostLayout,
  allowedAssets: readonly InstallationAsset[],
  repoRoot: string,
): string {
  if (action.kind !== "remove-path" && action.kind !== "remove-symlink") {
    throw new Error(`Jenis aksi laptop tidak didukung: ${action.kind}`);
  }
  if (/[\0\r\n]/.test(action.target)) throw new Error("Target laptop memuat karakter terlarang");
  if (!path.isAbsolute(action.target)) throw new Error("Target laptop wajib absolut");
  if (action.target.split(/[\\/]+/).includes("..")) throw new Error("Target laptop mengandung ..");
  const resolved = path.resolve(action.target);
  const home = path.resolve(layout.home);
  if (resolved === home) throw new Error("Home tidak boleh dihapus");
  if (!pathInside(home, resolved)) throw new Error("Target laptop di luar home");
  const allowedByAsset = allowedAssets.some((asset) => {
    if (asset.scope !== "laptop" || asset.ownership !== "project-exclusive") return false;
    if (!path.isAbsolute(asset.location)) return false;
    const location = path.resolve(asset.location);
    return pathInside(location, resolved);
  });
  const insideTls =
    pathInside(path.resolve(layout.laptopTls), resolved) &&
    resolved !== path.resolve(layout.laptopTls);
  if (!allowedByAsset && !insideTls) {
    throw new Error("Target laptop bukan milik proyek yang tercatat");
  }
  const protectedPaths = [
    path.resolve(repoRoot),
    path.resolve(layout.laptopReportsRoot),
    path.resolve(layout.home, ".ssh"),
    path.resolve(layout.home, ".local", "share", "mkcert"),
    path.resolve(layout.home, ".config"),
  ];
  for (const protectedPath of protectedPaths) {
    if (resolved === protectedPath || pathInside(protectedPath, resolved)) {
      throw new Error(`Target laptop melindungi path bersama/sumber: ${protectedPath}`);
    }
  }
  if (resolved === path.resolve(layout.laptopTls)) {
    throw new Error("Direktori TLS proyek tidak dihapus secara rekursif");
  }
  for (const guarded of LAPTOP_PROTECTED_DIRS) {
    const candidate = path.resolve(layout.home, guarded);
    if (pathInside(candidate, resolved))
      throw new Error("Target laptop menyentuh direktori bersama");
  }
  const relative = path.relative(home, resolved);
  const parts = relative.split(path.sep).filter((part) => part.length > 0);
  let current = home;
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = path.join(current, parts[index] ?? "");
    if (!existsSync(current)) break;
    let stat: Stats;
    try {
      stat = lstatSync(current);
    } catch {
      break;
    }
    if (stat.isSymbolicLink()) throw new Error(`Induk target adalah symlink: ${current}`);
  }
  if (existsSync(resolved)) {
    let stat: Stats;
    let parentStat: Stats;
    try {
      stat = lstatSync(resolved);
      parentStat = statSync(path.dirname(resolved));
    } catch (error) {
      throw new Error(`Target laptop tidak dapat diperiksa: ${errorMessage(error)}`);
    }
    if (action.kind === "remove-path" && stat.isSymbolicLink()) {
      throw new Error("Target laptop adalah symlink; gunakan remove-symlink");
    }
    if (action.kind === "remove-symlink" && !stat.isSymbolicLink()) {
      throw new Error("Target laptop bukan symlink");
    }
    if (stat.dev !== parentStat.dev) throw new Error("Target laptop adalah mount asing");
    if (stat.isDirectory() && resolved !== path.resolve(layout.laptopTls)) {
      const stack = [resolved];
      while (stack.length > 0) {
        const currentDir = stack.pop();
        if (!currentDir) continue;
        let entries: string[];
        try {
          entries = readdirSync(currentDir);
        } catch {
          continue;
        }
        for (const name of entries) {
          const child = path.join(currentDir, name);
          try {
            const childStat = lstatSync(child);
            if (childStat.isDirectory() && !childStat.isSymbolicLink()) {
              if (childStat.dev !== stat.dev) {
                throw new Error(`Mount asing terdeteksi di dalam target: ${child}`);
              }
              stack.push(child);
            }
          } catch (error) {
            if (error instanceof Error && error.message.includes("Mount asing")) throw error;
          }
        }
      }
    }
  }
  return resolved;
}

function executeLaptopAction(
  action: DecommissionAction,
  resolvedTarget: string,
): RemoteApplyResult["results"][number] {
  if (action.id.length === 0) {
    return { id: action.id, status: "failed", changed: false, error: "ID aksi kosong" };
  }
  try {
    if (!existsSync(resolvedTarget)) {
      return { id: action.id, status: "noop", changed: false };
    }
    const stat = lstatSync(resolvedTarget);
    if (action.kind === "remove-symlink") {
      if (!stat.isSymbolicLink()) {
        return {
          id: action.id,
          status: "failed",
          changed: false,
          error: "Target bukan symlink",
        };
      }
      unlinkSync(resolvedTarget);
      return { id: action.id, status: "ok", changed: true };
    }
    if (stat.isSymbolicLink()) {
      return {
        id: action.id,
        status: "failed",
        changed: false,
        error: "Target adalah symlink; gunakan remove-symlink",
      };
    }
    if (stat.isDirectory()) {
      rmSync(resolvedTarget, { recursive: true, force: false });
    } else {
      unlinkSync(resolvedTarget);
    }
    return { id: action.id, status: "ok", changed: true };
  } catch (error) {
    return {
      id: action.id,
      status: "failed",
      changed: false,
      error: errorMessage(error),
    };
  }
}

async function executeGithubAction(
  runner: CommandRunner,
  action: DecommissionAction,
): Promise<RemoteApplyResult["results"][number]> {
  const parsed = parseGithubLocation(action.target);
  if (!parsed) {
    return { id: action.id, status: "failed", changed: false, error: "Lokasi GitHub tidak valid" };
  }
  if (/[\0\r\n]/.test(parsed.id) || parsed.id.includes("..")) {
    return { id: action.id, status: "failed", changed: false, error: "ID GitHub tidak aman" };
  }
  const repo = parsed.repo;
  let args: string[];
  switch (action.kind) {
    case "github-remove-environment":
      args = ["api", "-X", "DELETE", `repos/${repo}/environments/${encodeURIComponent(parsed.id)}`];
      break;
    case "github-remove-artifact":
      args = ["api", "-X", "DELETE", `repos/${repo}/actions/artifacts/${parsed.id}`];
      break;
    case "github-remove-cache":
      args = ["api", "-X", "DELETE", `repos/${repo}/actions/caches/${parsed.id}`];
      break;
    case "github-remove-secret":
      args = ["secret", "delete", parsed.id, "--repo", repo];
      break;
    case "github-remove-variable":
      args = ["variable", "delete", parsed.id, "--repo", repo];
      break;
    case "github-remove-runner":
      args = ["api", "-X", "DELETE", `repos/${repo}/actions/runners/${parsed.id}`];
      break;
    case "github-deactivate-deployment":
      args = [
        "api",
        "-X",
        "POST",
        `repos/${repo}/deployments/${parsed.id}/statuses`,
        "-f",
        "state=inactive",
      ];
      break;
    default:
      return {
        id: action.id,
        status: "failed",
        changed: false,
        error: "Jenis aksi GitHub tidak dikenal",
      };
  }
  try {
    const result = await runner.run("gh", args);
    if (result.code === 0) return { id: action.id, status: "ok", changed: true };
    const detail = (result.stderr || result.stdout).trim();
    if (/not found|404|no such/i.test(detail)) {
      return { id: action.id, status: "noop", changed: false };
    }
    return {
      id: action.id,
      status: "failed",
      changed: false,
      error: `gh gagal (kode ${String(result.code)}): ${detail.slice(0, 200)}`,
    };
  } catch (error) {
    return { id: action.id, status: "failed", changed: false, error: errorMessage(error) };
  }
}

function journalMutationCount(layout: HostLayout, installationId: string): number {
  return readJournal(layout, installationId).filter(
    (entry) => entry.phase === "result" && entry.changed === true,
  ).length;
}

function maintenanceFenceFile(layout: HostLayout, installationId: string): string {
  return path.join(layout.installationReportDir(installationId), "maintenance-fence.json");
}

function readMaintenanceFence(file: string): string | null {
  if (!existsSync(file)) return null;
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isRecord(raw) ||
    typeof raw["token"] !== "string" ||
    !/^[A-Za-z0-9_-]{32}$/.test(raw["token"])
  ) {
    throw new Error("Berkas token pemeliharaan tidak valid");
  }
  return raw["token"];
}

function localApplyLockFile(layout: HostLayout, installationId: string): string {
  return path.join(layout.installationReportDir(installationId), "apply.lock");
}

function errorCode(error: unknown): string | null {
  return isRecord(error) && typeof error["code"] === "string" ? error["code"] : null;
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function acquireLocalApplyLock(layout: HostLayout, installationId: string, now: Date): () => void {
  const file = localApplyLockFile(layout, installationId);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(
        file,
        JSON.stringify({ schemaVersion: 1, pid: process.pid, startedAt: now.toISOString() }) + "\n",
        { encoding: "utf8", flag: "wx", mode: 0o600 },
      );
      return () => {
        try {
          const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
          if (isRecord(raw) && raw["pid"] === process.pid) {
            unlinkSync(file);
          }
        } catch {
          return;
        }
      };
    } catch (error) {
      const code = errorCode(error);
      if (code !== "EEXIST") throw error;
      let stale = false;
      try {
        const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (isRecord(raw) && typeof raw["pid"] === "number" && !processAlive(raw["pid"])) {
          stale = true;
        }
      } catch {
        stale = false;
      }
      if (!stale) {
        throw new Error("Apply lain untuk instalasi ini sedang berjalan; tunggu selesai");
      }
      rmSync(file, { force: true });
    }
  }
  throw new Error("Gagal memperoleh lock apply lokal");
}

export async function applyDecommission(options: ApplyOptions): Promise<ApplyResult> {
  const plan = validateDecommissionPlan(options.plan);
  const nowDate = options.now();
  if (options.host !== plan.host) {
    throw new Error(
      `Host rencana (${plan.host}) tidak cocok dengan host perintah (${options.host})`,
    );
  }
  if (options.confirm !== plan.installationId) {
    throw new Error("Konfirmasi --confirm harus sama persis dengan ID instalasi rencana");
  }
  if (Date.parse(plan.expiresAt) <= nowDate.getTime()) {
    throw new Error("Rencana sudah kedaluwarsa; buat rencana baru");
  }
  validatePlanBaseline(options.layout, plan);
  const releaseLocalLock = acquireLocalApplyLock(options.layout, plan.installationId, nowDate);
  try {
    return await applyDecommissionLocked(options, plan);
  } finally {
    releaseLocalLock();
  }
}

async function applyDecommissionLocked(
  options: ApplyOptions,
  plan: DecommissionPlan,
): Promise<ApplyResult> {
  const collected = await collectInventory({
    host: options.host,
    scopes: plan.scopes,
    layout: options.layout,
    hostImpl: options.hostImpl,
    runner: options.runner,
    now: options.now,
    installationId: plan.installationId,
    allowRemovedServer: true,
    repoRoot: options.repoRoot,
  });
  const incomplete = collected.scopes.filter((scope) => scope.status !== "complete");
  if (incomplete.length > 0) {
    throw new Error(
      `Scope belum lengkap sehingga apply ditolak: ${incomplete
        .map((scope) => `${scope.scope} (${scope.reason ?? "tidak diketahui"})`)
        .join("; ")}`,
    );
  }
  if (
    plan.account.uid !== collected.hostIdentity.uid ||
    plan.account.user !== collected.hostIdentity.user
  ) {
    throw new Error("Akun host tidak cocok dengan rencana");
  }
  if (plan.hostname !== undefined && plan.hostname !== collected.hostIdentity.hostname) {
    throw new Error("Identitas hostname tidak cocok dengan rencana");
  }

  const trustedInventory =
    collected.inventory ?? loadLaptopInventoryCopy(options.layout, plan.installationId);
  if (!trustedInventory) {
    throw new Error(
      "Inventaris instalasi hilang di server dan salinan laptop tidak tersedia; menolak penghapusan berdasarkan nama",
    );
  }
  if (trustedInventory.installationId !== plan.installationId) {
    throw new Error("ID instalasi inventaris tidak cocok dengan rencana");
  }
  if (
    trustedInventory.host.hostname !== collected.hostIdentity.hostname ||
    trustedInventory.host.uid !== collected.hostIdentity.uid ||
    (trustedInventory.host.user !== undefined &&
      trustedInventory.host.user !== collected.hostIdentity.user)
  ) {
    throw new Error("Identitas host inventaris tidak cocok dengan host target");
  }
  collected.inventory = trustedInventory;
  if (collected.inventorySource === "missing") collected.inventorySource = "laptop";
  if (stableDigest(trustedInventory) !== plan.inventoryDigest) {
    throw new Error("Inventaris target berubah sejak rencana dibuat; minta rencana baru");
  }

  const ownMaintenanceRunKey = `maintenance:${plan.installationId}`;
  const ownMaintenanceOwner = `decommission:${plan.installationId}`;
  const activeSlot = collected.activeSlot;
  const ownMaintenanceIdentity =
    (activeSlot.lockOwner ?? "") === ownMaintenanceOwner ||
    (activeSlot.lockRunKey ?? "") === ownMaintenanceRunKey;
  const ownMaintenanceLock = ownMaintenanceIdentity && activeSlot.lockMaintenance !== false;
  if ((activeSlot.locked && !ownMaintenanceLock) || activeSlot.activeSessions.length > 0) {
    throw new Error(
      `Slot atau sesi aktif terdeteksi (${activeSlot.lockOwner ?? activeSlot.activeSessions.join(",")}); hentikan dulu sebelum apply`,
    );
  }

  const planDigest = stableDigest(plan);
  const journal = readJournal(options.layout, plan.installationId);
  const hasPlanJournal = journal.some((entry) => entry.planDigest === planDigest);
  const completedKeys = new Set<string>();
  for (const entry of journal) {
    if (
      entry.planDigest === planDigest &&
      entry.phase === "result" &&
      (entry.status === "ok" || entry.status === "noop") &&
      typeof entry.kind === "string" &&
      typeof entry.target === "string"
    ) {
      completedKeys.add(normalizeActionKey(entry.kind, entry.target));
    }
  }
  if (!hasPlanJournal && collected.inventorySource === "server") {
    const freshSnapshotDigest = computeSnapshotDigest(collected.snapshot);
    if (freshSnapshotDigest !== plan.snapshotDigest) {
      throw new Error("Snapshot target berubah sejak rencana dibuat; minta rencana baru");
    }
  }

  const fresh = buildDecommissionPlan(collected, {
    host: options.host,
    scopes: plan.scopes,
    now: options.now,
  });
  const freshByKey = new Map(
    fresh.actions.map((action) => [normalizeActionKey(action.kind, action.target), action]),
  );
  const freshByTarget = new Map(fresh.actions.map((action) => [action.target, action]));
  const planByKey = new Map(
    plan.actions.map((action) => [normalizeActionKey(action.kind, action.target), action]),
  );
  const trustedActionKeys = new Set<string>();
  for (const asset of trustedInventory.assets) {
    if (asset.ownership !== "project-exclusive") continue;
    const mapped = actionKindForAsset(asset);
    if (!mapped) continue;
    trustedActionKeys.add(normalizeActionKey(mapped.kind, mapped.target));
  }
  if (collected.observation && plan.scopes.includes("server")) {
    trustedActionKeys.add(
      normalizeActionKey(
        "remove-path",
        normalizeRemotePath(collected.observation.layout.installationFile),
      ),
    );
  }
  const execute: DecommissionAction[] = [];
  const skippedNoop: string[] = [];
  for (const planAction of plan.actions) {
    if (planAction.excluded) {
      throw new Error(`Aksi rencana tidak boleh dikecualikan: ${planAction.target}`);
    }
    if (planAction.scope === "laptop") {
      validateLaptopTarget(
        planAction,
        options.layout,
        trustedInventory.assets,
        options.repoRoot ?? process.cwd(),
      );
    } else if (planAction.scope === "github") {
      if (!parseGithubLocation(planAction.target)) {
        throw new Error(`Lokasi GitHub tidak valid: ${planAction.target}`);
      }
    } else {
      if (!collected.observation) {
        throw new Error("Observasi host tidak tersedia untuk memvalidasi rencana");
      }
      validateRemoteActionTarget(planAction, collected.observation);
    }
    const key = normalizeActionKey(planAction.kind, planAction.target);
    const freshAction = freshByKey.get(key);
    if (!freshAction) {
      const conflicting = freshByTarget.get(planAction.target);
      if (conflicting) {
        throw new Error(`Target berubah jenis aksi sejak rencana dibuat: ${planAction.target}`);
      }
      if (!trustedActionKeys.has(key) && !completedKeys.has(key)) {
        throw new Error(
          `Target rencana bukan aset proyek tepercaya atau berada di luar allowlist: ${planAction.target}`,
        );
      }
      const observed = collected.snapshot.assets.find((asset) => {
        if (asset.location === planAction.target) return true;
        if (planAction.kind.startsWith("docker-")) {
          return parseDockerAssetId(asset.location, asset.id) === planAction.target;
        }
        return false;
      });
      if (observed && observed.ownership !== "project-exclusive" && observed.state !== "absent") {
        throw new Error(`Kepemilikan target berubah sejak rencana dibuat: ${planAction.target}`);
      }
      skippedNoop.push(planAction.id);
      continue;
    }
    if (completedKeys.has(key)) {
      const destructiveKind =
        planAction.kind === "remove-path" ||
        planAction.kind === "remove-symlink" ||
        planAction.kind.startsWith("docker-remove-") ||
        planAction.kind.startsWith("github-remove-") ||
        planAction.kind === "github-deactivate-deployment";
      if (destructiveKind) {
        throw new Error(
          `Target muncul kembali setelah aksi selesai menurut jurnal: ${planAction.target}; minta rencana baru`,
        );
      }
      skippedNoop.push(planAction.id);
      continue;
    }
    if (
      freshAction.owner !== planAction.owner ||
      freshAction.scope !== planAction.scope ||
      freshAction.estimatedBytes !== planAction.estimatedBytes ||
      freshAction.requiresAdmin !== planAction.requiresAdmin ||
      freshAction.requiresAuth !== planAction.requiresAuth ||
      freshAction.ownership !== planAction.ownership
    ) {
      throw new Error(
        `Target berubah (pemilik/ukuran/scope) sejak rencana dibuat: ${planAction.target}`,
      );
    }
    execute.push(freshAction);
  }
  for (const freshAction of fresh.actions) {
    const key = normalizeActionKey(freshAction.kind, freshAction.target);
    if (planByKey.has(key)) continue;
    throw new Error(`Target baru atau berubah tidak ada dalam rencana: ${freshAction.target}`);
  }
  const orderById = new Map(fresh.actions.map((action, index) => [action.id, index]));
  execute.sort((left, right) => (orderById.get(left.id) ?? 0) - (orderById.get(right.id) ?? 0));
  if (
    execute.some((action) => action.scope === "github") &&
    options.confirmGithub !== String(plan.repositoryId)
  ) {
    throw new Error("Perubahan GitHub memerlukan --confirm-github dengan ID repositori rencana");
  }
  if (
    execute.some(
      (action) => action.kind === "docker-remove-volume" || action.scope === "ai-plane",
    ) &&
    options.confirmPersistentData !== plan.installationId
  ) {
    throw new Error(
      "Penghapusan data persisten memerlukan --confirm-persistent-data dengan ID instalasi rencana",
    );
  }

  const remoteActionNeeded = execute.some(
    (action) => action.scope !== "laptop" && action.scope !== "github",
  );
  if (remoteActionNeeded && (!collected.observation || collected.observationError)) {
    throw new Error(
      `Host tidak dapat diverifikasi untuk apply: ${collected.observationError ?? "observasi kosong"}`,
    );
  }
  const resolvedLaptopTargets = new Map<string, string>();
  for (const action of execute) {
    if (action.scope === "laptop") {
      const resolved = validateLaptopTarget(
        action,
        options.layout,
        trustedInventory.assets,
        options.repoRoot ?? process.cwd(),
      );
      resolvedLaptopTargets.set(action.id, resolved);
    } else if (action.scope === "github") {
      const parsed = parseGithubLocation(action.target);
      if (!parsed) throw new Error(`Lokasi GitHub tidak valid: ${action.target}`);
    } else {
      if (!collected.observation) throw new Error("Observasi host tidak tersedia");
      validateRemoteActionTarget(action, collected.observation);
    }
  }

  const remoteScopeNeeded = plan.scopes.some(
    (scope) =>
      scope === "server" || scope === "system" || scope === "docker" || scope === "ai-plane",
  );
  const maintenanceNeeded =
    remoteScopeNeeded &&
    collected.observation !== null &&
    (remoteActionNeeded ||
      ownMaintenanceLock ||
      (execute.length > 0 && collected.inventorySource === "server"));
  let maintenance: MaintenanceBinding | null = null;
  const fenceFile = maintenanceFenceFile(options.layout, plan.installationId);
  if (maintenanceNeeded) {
    const existingFence = readMaintenanceFence(fenceFile);
    if (ownMaintenanceLock && existingFence === null) {
      throw new Error("Lock pemeliharaan gagal dilanjutkan karena token fencing tidak ditemukan");
    }
    const fenceToken = existingFence ?? randomToken(24);
    if (existingFence === null) {
      atomicWriteJson(fenceFile, { token: fenceToken }, 0o600);
    }
    maintenance = maintenanceBinding(plan, planDigest, fenceToken);
    if (execute.length > 0) {
      await applyRemoteMaintenance({
        hostImpl: options.hostImpl,
        plan,
        planDigest,
        token: fenceToken,
        action: "acquire",
      });
      try {
        await recheckAfterMaintenance({
          options,
          plan,
          maintenance,
          fresh,
        });
      } catch (error) {
        let releaseError: string | null = null;
        try {
          await applyRemoteMaintenance({
            hostImpl: options.hostImpl,
            plan,
            planDigest,
            token: fenceToken,
            action: "release",
          });
        } catch (releaseFailure) {
          releaseError = errorMessage(releaseFailure);
        }
        throw new Error(
          releaseError
            ? `${errorMessage(error)}; pelepasan lock pemeliharaan gagal: ${releaseError}`
            : errorMessage(error),
        );
      }
    } else if (ownMaintenanceLock) {
      await recheckAfterMaintenance({
        options,
        plan,
        maintenance,
        fresh,
      });
    }
  }
  const result = await executeApplyActions({
    plan,
    planDigest,
    collected,
    execute,
    skippedNoop,
    layout: options.layout,
    hostImpl: options.hostImpl,
    runner: options.runner,
    now: options.now,
    resolvedLaptopTargets,
    maintenance,
  });
  if (result.ok && maintenance) {
    await applyRemoteMaintenance({
      hostImpl: options.hostImpl,
      plan,
      planDigest,
      token: maintenance.token,
      action: "release",
    });
    unlinkSync(fenceFile);
  }
  return result;
}

interface MaintenanceBinding {
  installationId: string;
  planDigest: string;
  owner: string;
  runKey: string;
  token: string;
  ttlMs: number;
}

function maintenanceBinding(
  plan: DecommissionPlan,
  planDigest: string,
  token: string,
): MaintenanceBinding {
  return {
    installationId: plan.installationId,
    planDigest,
    owner: `decommission:${plan.installationId}`,
    runKey: `maintenance:${plan.installationId}`,
    token,
    ttlMs: PLAN_TTL_MS,
  };
}

async function recheckAfterMaintenance(input: {
  options: ApplyOptions;
  plan: DecommissionPlan;
  maintenance: MaintenanceBinding | null;
  fresh: DecommissionPlan;
}): Promise<void> {
  const { options, plan, maintenance, fresh } = input;
  const second = await collectInventory({
    host: options.host,
    scopes: plan.scopes,
    layout: options.layout,
    hostImpl: options.hostImpl,
    runner: options.runner,
    now: options.now,
    installationId: plan.installationId,
    allowRemovedServer: true,
    repoRoot: options.repoRoot,
  });
  const incomplete = second.scopes.filter((scope) => scope.status !== "complete");
  if (incomplete.length > 0) {
    throw new Error(
      `Scope berubah tidak lengkap setelah pengambilan lock: ${incomplete
        .map((scope) => `${scope.scope} (${scope.reason ?? "tidak diketahui"})`)
        .join("; ")}`,
    );
  }
  if (
    plan.account.uid !== second.hostIdentity.uid ||
    plan.account.user !== second.hostIdentity.user ||
    (plan.hostname !== undefined && plan.hostname !== second.hostIdentity.hostname)
  ) {
    throw new Error("Identitas host berubah setelah pengambilan lock");
  }
  const slot = second.activeSlot;
  const ownIdentity =
    (slot.lockOwner ?? "") === maintenance?.owner ||
    (slot.lockRunKey ?? "") === maintenance?.runKey;
  if (
    slot.activeSessions.length > 0 ||
    (slot.locked && !(slot.lockMaintenance === true && ownIdentity))
  ) {
    throw new Error(
      `Slot atau sesi aktif terdeteksi setelah pengambilan lock (${slot.lockOwner ?? slot.activeSessions.join(",")})`,
    );
  }
  const secondFresh = buildDecommissionPlan(second, {
    host: options.host,
    scopes: plan.scopes,
    now: options.now,
  });
  const firstKeys = fresh.actions.map((action) => normalizeActionKey(action.kind, action.target));
  const secondKeys = secondFresh.actions.map((action) =>
    normalizeActionKey(action.kind, action.target),
  );
  if (
    firstKeys.length !== secondKeys.length ||
    firstKeys.some((key, index) => key !== secondKeys[index])
  ) {
    throw new Error("Target berubah selama pengambilan lock pemeliharaan; minta rencana baru");
  }
  if (second.inventory && stableDigest(second.inventory) !== plan.inventoryDigest) {
    throw new Error("Inventaris target berubah selama pengambilan lock pemeliharaan");
  }
}

async function applyRemoteMaintenance(input: {
  hostImpl: DecommissionHost;
  plan: DecommissionPlan;
  planDigest: string;
  token: string;
  action: RemoteMaintenanceRequest["action"];
}): Promise<void> {
  const response = await input.hostImpl.apply({
    installationId: input.plan.installationId,
    repository: input.plan.repository,
    actions: [],
    maintenance: {
      action: input.action,
      ...maintenanceBinding(input.plan, input.planDigest, input.token),
    },
  });
  if (!response.maintenance) {
    throw new Error(`Respons lock pemeliharaan tidak tersedia (${input.action})`);
  }
  if (!response.maintenance.ok) {
    throw new Error(
      `Lock pemeliharaan gagal (${input.action}): ${response.maintenance.error ?? "tidak diketahui"}`,
    );
  }
}

async function executeApplyActions(input: {
  plan: DecommissionPlan;
  planDigest: string;
  collected: CollectedState;
  execute: DecommissionAction[];
  skippedNoop: string[];
  layout: HostLayout;
  hostImpl: DecommissionHost;
  runner: CommandRunner;
  now: () => Date;
  resolvedLaptopTargets: Map<string, string>;
  maintenance: MaintenanceBinding | null;
}): Promise<ApplyResult> {
  const executed: ApplyResult["executed"] = [];
  const failed: string[] = [];
  let mutations = 0;
  const resolvedLaptopTargets = input.resolvedLaptopTargets;
  const cacheRoot = input.collected.observation
    ? observationCacheRoot(input.collected.observation)
    : null;
  for (const action of input.execute) {
    const intentAt = nowIso(input.now);
    appendJournalEntry(input.layout, input.plan.installationId, {
      schemaVersion: 1,
      installationId: input.plan.installationId,
      planDigest: input.planDigest,
      actionId: action.id,
      kind: action.kind,
      target: action.target,
      phase: "intent",
      at: intentAt,
    });
    let result: RemoteApplyResult["results"][number];
    if (action.scope === "laptop") {
      const resolved = resolvedLaptopTargets.get(action.id);
      result = resolved
        ? executeLaptopAction(action, resolved)
        : { id: action.id, status: "failed", changed: false, error: "Target laptop tidak valid" };
    } else if (action.scope === "github") {
      result = await executeGithubAction(input.runner, action);
    } else {
      try {
        if (!input.maintenance) {
          throw new Error("Token fencing pemeliharaan tidak tersedia untuk aksi remote");
        }
        const response = await input.hostImpl.apply({
          installationId: input.plan.installationId,
          repository: REPOSITORY,
          actions: [
            {
              id: action.id,
              kind: action.kind,
              target: action.target,
              owner: action.owner,
            },
          ],
          ...(cacheRoot !== null ? { cacheRoot } : {}),
          maintenance: {
            action: "verify",
            ...input.maintenance,
          },
        });
        if (!response.maintenance) {
          throw new Error("Respons fencing pemeliharaan tidak tersedia");
        }
        if (!response.maintenance.ok) {
          throw new Error(
            `Fencing pemeliharaan ditolak: ${response.maintenance.error ?? "tidak diketahui"}`,
          );
        }
        result = response.results.find((item) => item.id === action.id) ?? {
          id: action.id,
          status: "failed",
          changed: false,
          error: "Host tidak mengembalikan hasil aksi",
        };
      } catch (error) {
        result = {
          id: action.id,
          status: "failed",
          changed: false,
          error: errorMessage(error).slice(0, 200),
        };
      }
    }
    appendJournalEntry(input.layout, input.plan.installationId, {
      schemaVersion: 1,
      installationId: input.plan.installationId,
      planDigest: input.planDigest,
      actionId: action.id,
      kind: action.kind,
      target: action.target,
      phase: "result",
      status: result.status,
      changed: result.changed,
      ...(result.error ? { error: result.error.slice(0, 200) } : {}),
      at: nowIso(input.now),
    });
    executed.push({
      actionId: action.id,
      kind: action.kind,
      target: action.target,
      status: result.status,
      changed: result.changed,
      ...(result.error ? { error: result.error } : {}),
    });
    if (result.changed) mutations += 1;
    if (result.status === "failed") {
      failed.push(action.id);
      break;
    }
  }
  return {
    ok: failed.length === 0,
    installationId: input.plan.installationId,
    planDigest: input.planDigest,
    journalFile: input.layout.journalFile(input.plan.installationId),
    executed,
    skippedNoop: input.skippedNoop,
    failed,
    mutations,
    journalMutations: journalMutationCount(input.layout, input.plan.installationId),
  };
}

function initialAssetPresent(
  asset: InstallationAsset,
  collection: ScopeCollection,
  collected: CollectedState,
): boolean {
  if (asset.scope === "laptop") {
    try {
      return existsSync(asset.location);
    } catch {
      return false;
    }
  }
  if (asset.scope === "github") {
    return collection.assets.some((item) => item.location === asset.location);
  }
  const obs = collected.observation;
  if (!obs) return false;
  if (asset.kind === "systemd-unit") {
    return obs.systemdUnits.some(
      (unit) =>
        unit.name === asset.name ||
        (unit.path !== null &&
          normalizeRemotePath(unit.path) === normalizeRemotePath(asset.location)),
    );
  }
  if (asset.kind === "process") {
    const match = /^\/proc\/([1-9][0-9]*)$/.exec(asset.location);
    const pid = match?.[1] ? Number(match[1]) : Number.NaN;
    return Number.isSafeInteger(pid) && obs.processes.some((proc) => proc.pid === pid);
  }
  if (asset.kind === "vm") {
    return obs.vms.some(
      (vm) =>
        vm.name === asset.name ||
        (vm.path !== null && normalizeRemotePath(vm.path) === normalizeRemotePath(asset.location)),
    );
  }
  if (
    asset.kind === "docker-container" ||
    asset.kind === "docker-image" ||
    asset.kind === "docker-volume" ||
    asset.kind === "docker-network"
  ) {
    const resource = dockerResourceFromKind(asset.kind);
    const idOrName = parseDockerAssetId(asset.location, asset.id);
    if (resource && idOrName && findObservedDocker(obs, resource, idOrName)) return true;
    return collection.assets.some((item) => item.location === asset.location);
  }
  if (asset.kind === "ai-plane-data") {
    return (
      obs.aiPlane.some((item) => item.path === asset.location || item.id === asset.id) ||
      collection.assets.some((item) => item.location === asset.location)
    );
  }
  if (asset.scope === "system") {
    const legacy = obs.legacy.find((item) => item.path === asset.location || item.id === asset.id);
    if (legacy) return legacy.exists;
  }
  const pathMap = observedPathMap(obs);
  if (pathMap.has(normalizeRemotePath(asset.location))) return true;
  return collection.assets.some(
    (item) => item.location === asset.location && item.state !== "absent",
  );
}

export async function verifyDecommission(options: VerifyOptions): Promise<VerifyResult> {
  const plan = validateDecommissionPlan(options.plan);
  const collected = await collectInventory({
    host: plan.host,
    scopes: plan.scopes,
    layout: options.layout,
    hostImpl: options.hostImpl,
    runner: options.runner,
    now: options.now,
    installationId: plan.installationId,
    allowRemovedServer: true,
    repoRoot: options.repoRoot,
  });
  const incomplete: Array<{ scope: DecommissionScope; reason: string }> = [];
  const residue: VerifyResult["residue"] = [];
  const exclusions: VerifyResult["exclusions"] = [];
  let initialInventory = loadLaptopInventoryCopy(options.layout, plan.installationId);
  if (!initialInventory && collected.inventory) initialInventory = collected.inventory;
  const scopeResults: VerifyResult["scopes"] = [];
  if (!initialInventory) {
    for (const scope of plan.scopes) {
      incomplete.push({
        scope,
        reason: "Salinan inventaris awal tidak ditemukan di arsip laptop",
      });
      scopeResults.push({
        scope,
        status: "incomplete",
        initialObjects: 0,
        removedObjects: 0,
        remainingObjects: 0,
        recoveredBytes: 0,
        reason: "Salinan inventaris awal tidak ditemukan di arsip laptop",
      });
    }
    return {
      exitCode: 2,
      status: "incomplete",
      installationId: plan.installationId,
      host: plan.host,
      scopes: scopeResults,
      summary: {
        initialObjects: 0,
        removedObjects: 0,
        remainingObjects: 0,
        recoveredBytes: 0,
        journalMutations: journalMutationCount(options.layout, plan.installationId),
      },
      exclusions: [],
      residue: [],
      incomplete,
    };
  }

  for (const scope of plan.scopes) {
    const collection = collected.scopes.find((item) => item.scope === scope);
    if (!collection || collection.status !== "complete") {
      const reason = collection?.reason ?? "Scope tidak diperiksa";
      incomplete.push({ scope, reason });
      scopeResults.push({
        scope,
        status: "incomplete",
        initialObjects: 0,
        removedObjects: 0,
        remainingObjects: 0,
        recoveredBytes: 0,
        reason,
      });
      continue;
    }
    const initialAssets = initialInventory.assets.filter(
      (asset) => asset.scope === scope && asset.ownership === "project-exclusive",
    );
    let removedObjects = 0;
    let recoveredBytes = 0;
    let remainingObjects = 0;
    const initialLocations = new Set(
      initialAssets.map((asset) =>
        asset.scope === "laptop" ? path.resolve(asset.location) : asset.location,
      ),
    );
    const initialIds = new Set(initialAssets.map((asset) => asset.id));
    for (const asset of initialAssets) {
      const present = initialAssetPresent(asset, collection, collected);
      if (present) {
        remainingObjects += 1;
        residue.push({
          scope,
          assetId: asset.id,
          name: asset.name,
          location: asset.location,
          ownership: asset.ownership,
        });
      } else {
        removedObjects += 1;
        recoveredBytes += asset.sizeBytes ?? 0;
      }
    }
    for (const asset of collection.assets) {
      if (asset.ownership === "shared" || asset.ownership === "out-of-scope") {
        if (asset.state !== "absent") {
          exclusions.push({
            name: asset.name,
            location: asset.location,
            owner: asset.owner,
            ownership: asset.ownership,
            reason: asset.cleanupAction,
          });
        }
        continue;
      }
      if (asset.ownership !== "project-exclusive") continue;
      if (asset.state === "absent") continue;
      const locationKey = asset.scope === "laptop" ? path.resolve(asset.location) : asset.location;
      if (initialLocations.has(locationKey) || initialIds.has(asset.id)) {
        if (!residue.some((item) => item.scope === scope && item.location === asset.location)) {
        }
        continue;
      }
      remainingObjects += 1;
      residue.push({
        scope,
        assetId: asset.id,
        name: asset.name,
        location: asset.location,
        ownership: asset.ownership,
      });
    }
    scopeResults.push({
      scope,
      status: remainingObjects > 0 ? "failed" : "clean",
      initialObjects: initialAssets.length,
      removedObjects,
      remainingObjects,
      recoveredBytes,
      reason: null,
    });
  }

  const summary = {
    initialObjects: scopeResults.reduce((total, item) => total + item.initialObjects, 0),
    removedObjects: scopeResults.reduce((total, item) => total + item.removedObjects, 0),
    remainingObjects: scopeResults.reduce((total, item) => total + item.remainingObjects, 0),
    recoveredBytes: scopeResults.reduce((total, item) => total + item.recoveredBytes, 0),
    journalMutations: journalMutationCount(options.layout, plan.installationId),
  };
  const hasResidue = residue.length > 0;
  const exitCode: VerifyResult["exitCode"] = hasResidue ? 1 : incomplete.length > 0 ? 2 : 0;
  const status: VerifyResult["status"] = hasResidue
    ? "failed"
    : incomplete.length > 0
      ? "incomplete"
      : "clean";
  return {
    exitCode,
    status,
    installationId: plan.installationId,
    host: plan.host,
    scopes: scopeResults,
    summary,
    exclusions,
    residue,
    incomplete,
  };
}

function defaultHostForCli(hostAlias: string, deps: RunCliDeps): DecommissionHost {
  if (deps.hostImpl) return deps.hostImpl;
  if (deps.transport) return createRemoteHost(hostAlias, deps.transport);
  return createRemoteHost(hostAlias);
}

export async function runDecommissionCli(
  argv: readonly string[],
  deps: RunCliDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const now = deps.now ?? (() => new Date());
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr(`[decommission] ${errorMessage(error)}\n`);
    return 1;
  }
  let layout: HostLayout;
  try {
    layout = deps.layout ?? resolveLocalHostLayout();
  } catch (error) {
    stderr(`[decommission] ${errorMessage(error)}\n`);
    return 1;
  }
  const hostImpl = defaultHostForCli(args.host, deps);
  const runner = deps.runner ?? createDefaultCommandRunner();
  const cwd = deps.cwd ?? process.cwd();

  try {
    if (args.command === "inventory") {
      const reportDir = path.resolve(
        cwd,
        args.reportDir ?? path.join("evidence", "infra-inventory"),
      );
      let previousSnapshot: InventorySnapshot | null = null;
      const latestJson = path.join(reportDir, "latest.json");
      if (existsSync(latestJson)) {
        try {
          previousSnapshot = readArchivedSnapshot(latestJson);
        } catch {
          previousSnapshot = null;
        }
      }
      const collected = await collectInventory({
        host: args.host,
        scopes: args.scopes,
        layout,
        hostImpl,
        runner,
        now,
        repoRoot: cwd,
        ...(previousSnapshot ? { baselineAssets: previousSnapshot.assets } : {}),
      });
      if (collected.inventory) {
        saveLaptopInventoryCopy(layout, collected.inventory);
      }
      if (previousSnapshot && previousSnapshot.installationId === collected.installationId) {
        collected.snapshot.changes = computeChanges(
          previousSnapshot.assets,
          collected.snapshot.assets,
        );
        collected.snapshot.remainingWork = buildRemainingWork(collected.snapshot.assets);
      }
      const archiveDir = layout.installationReportDir(collected.installationId);
      const written = writeInventoryReport({
        snapshot: collected.snapshot,
        reportDir,
        archiveDir,
        archiveRoot: layout.laptopReportsRoot,
      });
      if (args.json) {
        stdout(JSON.stringify(snapshotToJson(written.snapshot), null, 2) + "\n");
      } else {
        stdout(written.markdown);
        stdout(`\nLaporan: ${written.reportMarkdown}\nArsip: ${written.archiveMarkdown}\n`);
      }
      return written.complete ? 0 : 2;
    }

    if (args.command === "plan") {
      const collected = await collectInventory({
        host: args.host,
        scopes: args.scopes,
        layout,
        hostImpl,
        runner,
        now,
        repoRoot: cwd,
      });
      const incomplete = collected.scopes.filter((scope) => scope.status !== "complete");
      if (incomplete.length > 0) {
        const message = `Scope belum lengkap: ${incomplete
          .map((scope) => `${scope.scope} (${scope.reason ?? "tidak diketahui"})`)
          .join("; ")}\n`;
        if (args.json) {
          stdout(
            JSON.stringify(
              {
                ok: false,
                incomplete: incomplete.map((scope) => ({
                  scope: scope.scope,
                  reason: scope.reason,
                })),
              },
              null,
              2,
            ) + "\n",
          );
        } else {
          stderr(`[decommission] ${message}`);
        }
        return 2;
      }
      if (collected.inventory) saveLaptopInventoryCopy(layout, collected.inventory);
      const plan = buildDecommissionPlan(collected, {
        host: args.host,
        scopes: args.scopes,
        now,
      });
      if (args.out) {
        const outPath = path.resolve(cwd, args.out);
        writePlanFile(outPath, plan);
        savePlanBaseline(layout, plan);
        if (args.json) stdout(JSON.stringify(plan, null, 2) + "\n");
        else {
          stdout(
            `Rencana ditulis: ${outPath}\nID instalasi: ${plan.installationId}\nAksi: ${String(plan.actions.length)}\nPengecualian: ${String(plan.exclusions.length)}\nKedaluwarsa: ${plan.expiresAt}\n`,
          );
        }
      } else {
        stdout(JSON.stringify(plan, null, 2) + "\n");
      }
      return 0;
    }

    if (args.command === "apply") {
      if (!args.planPath) throw new Error("Flag --plan wajib untuk apply");
      if (!args.confirm) throw new Error("Flag --confirm wajib untuk apply");
      const plan = readPlanFile(path.resolve(cwd, args.planPath));
      if (args.host !== plan.host) {
        throw new Error(`Host rencana (${plan.host}) tidak cocok dengan --host (${args.host})`);
      }
      const result = await applyDecommission({
        plan,
        confirm: args.confirm,
        confirmGithub: args.confirmGithub,
        confirmPersistentData: args.confirmPersistentData,
        host: args.host,
        layout,
        hostImpl,
        runner,
        now,
        repoRoot: cwd,
      });
      if (args.json) stdout(JSON.stringify(result, null, 2) + "\n");
      else {
        stdout(
          `Apply ${result.ok ? "selesai" : "gagal"}: ${String(result.executed.length)} aksi dijalankan, ${String(result.mutations)} mutasi, ${String(result.skippedNoop.length)} target sudah hilang, jurnal ${result.journalFile}\n`,
        );
      }
      return result.ok ? 0 : 1;
    }

    if (!args.planPath) throw new Error("Flag --plan wajib untuk verify");
    const plan = readPlanFile(path.resolve(cwd, args.planPath));
    const result = await verifyDecommission({
      plan,
      layout,
      hostImpl,
      runner,
      now,
      repoRoot: cwd,
    });
    if (args.json) stdout(JSON.stringify(result, null, 2) + "\n");
    else {
      stdout(
        `Verify ${result.status} (kode ${String(result.exitCode)}): ${String(result.summary.removedObjects)}/${String(result.summary.initialObjects)} objek dihapus, ${String(result.summary.remainingObjects)} tersisa, ${String(result.summary.recoveredBytes)} byte dipulihkan, ${String(result.summary.journalMutations)} mutasi jurnal\n`,
      );
      for (const item of result.incomplete) {
        stdout(`- Belum lengkap ${item.scope}: ${item.reason}\n`);
      }
      for (const item of result.residue) {
        stdout(`- Residu ${item.scope}: ${item.location}\n`);
      }
    }
    return result.exitCode;
  } catch (error) {
    stderr(`[decommission] ${errorMessage(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void runDecommissionCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
