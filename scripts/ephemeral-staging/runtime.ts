import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  writeFileSync,
  rmSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import process from "node:process";
import { parse as parseYaml } from "yaml";
import {
  atomicWriteFile,
  atomicWriteJson,
  ensureDir,
  isRecord,
  isUnknownArray,
  pathInside,
  randomToken,
  readJsonFile,
  readdirSorted,
  safeJoin,
  sleepSync,
  stableDigest,
  withFileLock,
} from "./util.ts";
import { defaultDiskSpaceProbe, ensureCacheCapacity, publishBuildCache } from "./cache.ts";
import { readMaintenanceState } from "./maintenance-lock.ts";
import type { EnsureCacheCapacityOptions, BuildCheckResult } from "./cache.ts";
import { assignmentEvidenceFile, verifyRunnerAssignmentEvidenceFile } from "./assignment.ts";

export const DEFAULT_RUN_TTL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_HOST_LOCK_TTL_MS = 30 * 60 * 1000;
export const STAGING_OLLAMA_HOST_ALIAS = "host.docker.internal";
export const STAGING_OLLAMA_PORT = "11434";
export const STAGING_OLLAMA_BASE_URL = `http://${STAGING_OLLAMA_HOST_ALIAS}:${STAGING_OLLAMA_PORT}`;
export const STAGING_OLLAMA_TAGS_URL = `http://127.0.0.1:${STAGING_OLLAMA_PORT}/api/tags`;

export function validateStagingHostIpv4(value: string): string {
  const octets = value.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255) ||
    octets[0] === 0 ||
    octets[0] === 127 ||
    octets[0] === 169
  ) {
    throw new RuntimeError("Alamat IP host Ollama staging tidak valid");
  }
  return value;
}

export function resolveStagingHostIpv4(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env["STAGING_OLLAMA_HOST_IP"]?.trim();
  if (configured && configured.length > 0) return validateStagingHostIpv4(configured);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      try {
        return validateStagingHostIpv4(entry.address);
      } catch {
        continue;
      }
    }
  }
  throw new RuntimeError(
    "Alamat IP host Ollama staging tidak dapat ditentukan; set STAGING_OLLAMA_HOST_IP",
  );
}

const FULL_GIT_SHA = /^[0-9a-f]{40}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const RUN_ATTEMPT_PATTERN = /^[1-9][0-9]*$/;

export class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeError";
  }
}

export class RuntimeIsolationError extends RuntimeError {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeIsolationError";
  }
}

export function validateGitSha(value: string, label = "SHA"): string {
  if (!FULL_GIT_SHA.test(value)) {
    throw new RuntimeError(`${label} harus berupa SHA Git penuh 40 heksadesimal huruf kecil`);
  }
  return value;
}

export function validateRunIdentity(
  runId: string,
  runAttempt: string | number,
): NormalizedRunIdentity {
  const attemptText = typeof runAttempt === "number" ? String(runAttempt) : runAttempt;
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new RuntimeError(`run_id tidak valid: ${runId}`);
  }
  if (!RUN_ATTEMPT_PATTERN.test(attemptText)) {
    throw new RuntimeError(`run_attempt tidak valid: ${String(runAttempt)}`);
  }
  return {
    runId,
    runAttempt: attemptText,
    runKey: `${runId}-${attemptText}`,
  };
}

export interface NormalizedRunIdentity {
  runId: string;
  runAttempt: string;
  runKey: string;
}

export interface RunPaths {
  runKey: string;
  stateRunDir: string;
  inventoryFile: string;
  runRoot: string;
  workDir: string;
  checkoutDir: string;
  configDir: string;
  runtimeDir: string;
  homeDir: string;
  aiPlaneHome: string;
  tmpDir: string;
  depsDir: string;
  npmCacheDir: string;
  pipCacheDir: string;
  playwrightCacheDir: string;
  trivyCacheDir: string;
  quarantineDir: string;
  cacheOverlayDir: string;
  logsDir: string;
  bindDir: string;
  evidenceDir: string;
}

export function deriveRunPaths(options: {
  stateRoot: string;
  workRoot: string;
  identity: NormalizedRunIdentity;
}): RunPaths {
  const stateRuns = safeJoin(options.stateRoot, "runs");
  const stateRunDir = safeJoin(stateRuns, options.identity.runKey);
  const runRoot = safeJoin(options.workRoot, options.identity.runKey);
  return {
    runKey: options.identity.runKey,
    stateRunDir,
    inventoryFile: safeJoin(stateRunDir, "inventory.json"),
    runRoot,
    workDir: safeJoin(runRoot, "work"),
    checkoutDir: safeJoin(runRoot, "checkout"),
    configDir: safeJoin(runRoot, "config"),
    runtimeDir: safeJoin(runRoot, "runtime"),
    homeDir: safeJoin(runRoot, "home"),
    aiPlaneHome: safeJoin(runRoot, "ai-plane-home"),
    tmpDir: safeJoin(runRoot, "tmp"),
    depsDir: safeJoin(runRoot, "deps"),
    npmCacheDir: safeJoin(runRoot, "cache", "npm"),
    pipCacheDir: safeJoin(runRoot, "cache", "pip"),
    playwrightCacheDir: safeJoin(runRoot, "cache", "playwright"),
    trivyCacheDir: safeJoin(runRoot, "cache", "trivy"),
    quarantineDir: safeJoin(runRoot, "quarantine"),
    cacheOverlayDir: safeJoin(runRoot, "cache-overlay"),
    logsDir: safeJoin(runRoot, "logs"),
    bindDir: safeJoin(runRoot, "bind"),
    evidenceDir: safeJoin(options.stateRoot, "evidence"),
  };
}

export type ResourceKind =
  | "directory"
  | "composeProject"
  | "container"
  | "network"
  | "volume"
  | "image"
  | "builder"
  | "process"
  | "gpu"
  | "port"
  | "database"
  | "bucket"
  | "index"
  | "jitRunner"
  | "vm"
  | "cachePath"
  | "quarantinePath"
  | "bindMount"
  | "tempAccount"
  | "file";

export interface RunResource {
  kind: ResourceKind;
  id: string;
  createdAt: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface LeaseRecord {
  owner: string;
  pid: number;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
}

export type InventoryStatus =
  "prepared" | "provisioning" | "ready" | "active" | "cleaning" | "cleaned" | "failed";

export interface RunInventory {
  schemaVersion: 1;
  runId: string;
  runAttempt: string;
  runKey: string;
  sha: string;
  baseSha?: string | undefined;
  createdAt: string;
  updatedAt: string;
  status: InventoryStatus;
  lease: LeaseRecord;
  paths: RunPaths;
  resources: RunResource[];
  cleanupAttempts: number;
  lastCleanupAt?: string | undefined;
  cleanupEvidence?: string | undefined;
}

function ensureRunIdentity(inventory: RunInventory): void {
  validateGitSha(inventory.sha, "SHA kandidat");
  if (inventory.baseSha) validateGitSha(inventory.baseSha, "SHA dasar");
  const identity = validateRunIdentity(inventory.runId, inventory.runAttempt);
  if (identity.runKey !== inventory.runKey) throw new RuntimeError("runKey inventaris tidak cocok");
}

export function runLockFile(stateRoot: string): string {
  return safeJoin(stateRoot, "host.lock");
}

export function hostQuarantineFile(stateRoot: string): string {
  return safeJoin(stateRoot, "host-quarantine.json");
}

interface HostLockRecord {
  schemaVersion: 1;
  runKey: string;
  owner: string;
  pid: number;
  acquiredAt: string;
  expiresAt: string;
}

export interface AcquireHostLockOptions {
  stateRoot: string;
  runKey: string;
  owner?: string | undefined;
  ttlMs?: number | undefined;
  now?: (() => Date) | undefined;
  allowDuringMaintenance?: boolean | undefined;
}

export interface HostLockHandle {
  lockFile: string;
  runKey: string;
  owner: string;
  expiresAt: number;
}

export function acquireHostLock(options: AcquireHostLockOptions): HostLockHandle {
  const now = options.now ?? (() => new Date());
  const owner = options.owner ?? `supervisor-${String(process.pid)}`;
  const ttlMs = options.ttlMs ?? DEFAULT_HOST_LOCK_TTL_MS;
  ensureDir(options.stateRoot);
  const lockFile = runLockFile(options.stateRoot);
  if (options.allowDuringMaintenance !== true) {
    const maintenance = readMaintenanceState(options.stateRoot, now());
    if (maintenance.active) {
      throw new RuntimeError(
        `Kunci host ditolak saat pemeliharaan: ${maintenance.reason ?? "host dibekukan"}`,
      );
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockFile, "wx", 0o600);
      const record: HostLockRecord = {
        schemaVersion: 1,
        runKey: options.runKey,
        owner,
        pid: process.pid,
        acquiredAt: now().toISOString(),
        expiresAt: new Date(now().getTime() + ttlMs).toISOString(),
      };
      writeFileSync(fd, JSON.stringify(record, null, 2) + "\n");
      closeSync(fd);
      return {
        lockFile,
        runKey: options.runKey,
        owner,
        expiresAt: now().getTime() + ttlMs,
      };
    } catch (error) {
      if (!existsSync(lockFile)) throw error;
      let existing: HostLockRecord | undefined;
      try {
        const raw: unknown = readJsonFile(lockFile);
        if (isRecord(raw) && typeof raw["runKey"] === "string") {
          existing = {
            schemaVersion: 1,
            runKey: raw["runKey"],
            owner: typeof raw["owner"] === "string" ? raw["owner"] : "",
            pid: typeof raw["pid"] === "number" ? raw["pid"] : 0,
            acquiredAt: typeof raw["acquiredAt"] === "string" ? raw["acquiredAt"] : "",
            expiresAt: typeof raw["expiresAt"] === "string" ? raw["expiresAt"] : "",
          };
        }
      } catch {
        existing = undefined;
      }
      const expiresAt = existing ? Date.parse(existing.expiresAt) : Number.NaN;
      const expired = Number.isNaN(expiresAt) || expiresAt <= now().getTime();
      if (expired) {
        throw new RuntimeError("Kunci host kedaluwarsa memerlukan rekonsiliasi supervisor");
      }
      if (existing && existing.owner === owner && existing.runKey === options.runKey) {
        const renewedExpiresAt = now().getTime() + ttlMs;
        atomicWriteJson(
          lockFile,
          {
            schemaVersion: 1,
            runKey: options.runKey,
            owner,
            pid: process.pid,
            acquiredAt: existing.acquiredAt || now().toISOString(),
            expiresAt: new Date(renewedExpiresAt).toISOString(),
          },
          0o600,
        );
        return {
          lockFile,
          runKey: options.runKey,
          owner,
          expiresAt: renewedExpiresAt,
        };
      }
      throw new RuntimeError(
        `Kunci host sedang dipegang oleh ${existing?.owner || "proses lain"} untuk ${existing?.runKey || "run lain"}`,
      );
    }
  }
  throw new RuntimeError("Gagal memperoleh kunci host eksklusif");
}

export function heartbeatHostLock(
  handle: HostLockHandle,
  ttlMs = DEFAULT_HOST_LOCK_TTL_MS,
  now: () => Date = () => new Date(),
): void {
  if (!existsSync(handle.lockFile)) {
    throw new RuntimeError("Kunci host sudah tidak ada");
  }
  const raw: unknown = readJsonFile(handle.lockFile);
  if (!isRecord(raw) || raw["owner"] !== handle.owner || raw["runKey"] !== handle.runKey) {
    throw new RuntimeError("Kunci host dimiliki proses lain");
  }
  const updated: HostLockRecord = {
    schemaVersion: 1,
    runKey: handle.runKey,
    owner: handle.owner,
    pid: process.pid,
    acquiredAt: typeof raw["acquiredAt"] === "string" ? raw["acquiredAt"] : now().toISOString(),
    expiresAt: new Date(now().getTime() + ttlMs).toISOString(),
  };
  atomicWriteJson(handle.lockFile, updated, 0o600);
  handle.expiresAt = now().getTime() + ttlMs;
}

export function releaseHostLock(handle: HostLockHandle): void {
  if (!existsSync(handle.lockFile)) return;
  try {
    const raw: unknown = readJsonFile(handle.lockFile);
    if (isRecord(raw) && raw["owner"] === handle.owner && raw["runKey"] === handle.runKey) {
      rmSync(handle.lockFile, { force: true });
    }
  } catch {}
}

export function isHostLockStale(stateRoot: string, now: () => Date = () => new Date()): boolean {
  const lockFile = runLockFile(stateRoot);
  if (!existsSync(lockFile)) return false;
  try {
    const raw: unknown = readJsonFile(lockFile);
    if (!isRecord(raw) || typeof raw["expiresAt"] !== "string") return true;
    const expiresAt = Date.parse(raw["expiresAt"]);
    return Number.isNaN(expiresAt) || expiresAt <= now().getTime();
  } catch {
    return true;
  }
}

export interface HostQuarantineRecord {
  schemaVersion: 1;
  quarantinedAt: string;
  runId: string;
  runAttempt: string;
  runKey: string;
  sha: string;
  reason: string;
  residue: string[];
}

export function quarantineHost(options: {
  stateRoot: string;
  identity: NormalizedRunIdentity;
  sha: string;
  reason: string;
  residue?: string[] | undefined;
  now?: (() => Date) | undefined;
}): HostQuarantineRecord {
  const now = options.now ?? (() => new Date());
  const record: HostQuarantineRecord = {
    schemaVersion: 1,
    quarantinedAt: now().toISOString(),
    runId: options.identity.runId,
    runAttempt: options.identity.runAttempt,
    runKey: options.identity.runKey,
    sha: options.sha,
    reason: options.reason,
    residue: options.residue ?? [],
  };
  atomicWriteJson(hostQuarantineFile(options.stateRoot), record, 0o600);
  return record;
}

export function getHostQuarantine(stateRoot: string): HostQuarantineRecord | null {
  const file = hostQuarantineFile(stateRoot);
  if (!existsSync(file)) return null;
  const raw: unknown = readJsonFile(file);
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    typeof raw["reason"] !== "string" ||
    typeof raw["runKey"] !== "string"
  ) {
    return {
      schemaVersion: 1,
      quarantinedAt: new Date(0).toISOString(),
      runId: "",
      runAttempt: "",
      runKey: "",
      sha: "",
      reason: "Berkas karantina host rusak",
      residue: [],
    };
  }
  return {
    schemaVersion: 1,
    quarantinedAt: typeof raw["quarantinedAt"] === "string" ? raw["quarantinedAt"] : "",
    runId: typeof raw["runId"] === "string" ? raw["runId"] : "",
    runAttempt: typeof raw["runAttempt"] === "string" ? raw["runAttempt"] : "",
    runKey: typeof raw["runKey"] === "string" ? raw["runKey"] : "",
    sha: typeof raw["sha"] === "string" ? raw["sha"] : "",
    reason: raw["reason"],
    residue: isUnknownArray(raw["residue"])
      ? raw["residue"].filter((item): item is string => typeof item === "string")
      : [],
  };
}

export function clearHostQuarantine(stateRoot: string): boolean {
  const file = hostQuarantineFile(stateRoot);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

function defaultLease(now: Date, ttlMs: number): LeaseRecord {
  const timestamp = now.toISOString();
  return {
    owner: `supervisor-${String(process.pid)}`,
    pid: process.pid,
    acquiredAt: timestamp,
    heartbeatAt: timestamp,
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
  };
}

export function leaseIsExpired(inventory: RunInventory, now: Date): boolean {
  const expires = Date.parse(inventory.lease.expiresAt);
  return Number.isNaN(expires) || expires <= now.getTime();
}

export function heartbeatLease(
  inventoryFile: string,
  options: {
    owner?: string | undefined;
    ttlMs?: number | undefined;
    now?: (() => Date) | undefined;
  } = {},
): RunInventory {
  const now = options.now ?? (() => new Date());
  const ttlMs = options.ttlMs ?? DEFAULT_RUN_TTL_MS;
  return updateInventory(
    inventoryFile,
    (inventory) => {
      if (options.owner && inventory.lease.owner !== options.owner) {
        throw new RuntimeError("Lease run dimiliki supervisor lain");
      }
      const timestamp = now().toISOString();
      return {
        ...inventory,
        updatedAt: timestamp,
        lease: {
          ...inventory.lease,
          heartbeatAt: timestamp,
          expiresAt: new Date(now().getTime() + ttlMs).toISOString(),
        },
      };
    },
    now,
  );
}

export function updateInventory(
  inventoryFile: string,
  mutate: (inventory: RunInventory) => RunInventory,
  now: () => Date = () => new Date(),
): RunInventory {
  ensureDir(path.dirname(inventoryFile));
  const lockFile = `${inventoryFile}.lock`;
  return withFileLock(lockFile, () => {
    if (!existsSync(inventoryFile)) throw new RuntimeError("Inventaris run tidak ditemukan");
    const current = readInventoryFile(inventoryFile);
    const next = mutate(current);
    next.updatedAt = now().toISOString();
    atomicWriteJson(inventoryFile, next, 0o600);
    return next;
  });
}

export function readInventoryFile(inventoryFile: string): RunInventory {
  const raw: unknown = readJsonFile(inventoryFile);
  if (!isRunInventory(raw)) throw new RuntimeError("Inventaris run tidak valid");
  ensureRunIdentity(raw);
  return raw;
}

export function loadRunInventory(stateRoot: string, runKey: string): RunInventory | null {
  const file = safeJoin(stateRoot, "runs", runKey, "inventory.json");
  if (!existsSync(file)) return null;
  return readInventoryFile(file);
}

function isRunInventory(value: unknown): value is RunInventory {
  if (!isRecord(value) || value["schemaVersion"] !== 1) return false;
  if (
    typeof value["runId"] !== "string" ||
    typeof value["runAttempt"] !== "string" ||
    typeof value["runKey"] !== "string" ||
    typeof value["sha"] !== "string" ||
    typeof value["createdAt"] !== "string" ||
    typeof value["updatedAt"] !== "string" ||
    typeof value["status"] !== "string" ||
    !isRecord(value["lease"]) ||
    !isRecord(value["paths"]) ||
    !isUnknownArray(value["resources"]) ||
    typeof value["cleanupAttempts"] !== "number"
  ) {
    return false;
  }
  const statuses = ["prepared", "provisioning", "ready", "active", "cleaning", "cleaned", "failed"];
  if (!statuses.includes(value["status"])) return false;
  if (!isUnknownArray(value["resources"])) return false;
  return value["resources"].every(
    (resource) =>
      isRecord(resource) &&
      typeof resource["kind"] === "string" &&
      typeof resource["id"] === "string" &&
      typeof resource["createdAt"] === "string",
  );
}

export function plannedRunResources(
  paths: RunPaths,
  identity: NormalizedRunIdentity,
): RunResource[] {
  const now = new Date().toISOString();
  const directoryPaths = [
    paths.runRoot,
    paths.workDir,
    paths.checkoutDir,
    paths.configDir,
    paths.runtimeDir,
    paths.homeDir,
    paths.aiPlaneHome,
    paths.tmpDir,
    paths.depsDir,
    paths.npmCacheDir,
    paths.pipCacheDir,
    paths.playwrightCacheDir,
    paths.trivyCacheDir,
    paths.quarantineDir,
    paths.cacheOverlayDir,
    paths.logsDir,
    paths.bindDir,
  ];
  const prefix = identity.runKey.toLowerCase();
  const builder = `gemastik-builder-${prefix}`;
  const buildkitContainer = `buildx_buildkit_${builder}0`;
  return [
    ...directoryPaths.map((directory) => ({
      kind: "directory" as const,
      id: directory,
      createdAt: now,
    })),
    { kind: "composeProject", id: `gemastik-${prefix}`, createdAt: now },
    { kind: "builder", id: builder, createdAt: now },
    { kind: "container", id: buildkitContainer, createdAt: now },
    { kind: "volume", id: `${buildkitContainer}_state`, createdAt: now },
    { kind: "network", id: `gemastik-${prefix}-default`, createdAt: now },
    { kind: "network", id: `gemastik-${prefix}-shared`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}-platform-postgres`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}-platform-seaweedfs`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}_ppid_postgres_data`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}_ppid_uploads`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}_dukcapil_data`, createdAt: now },
    { kind: "volume", id: `gemastik-${prefix}_dpmptsp_data`, createdAt: now },
  ];
}

export interface CreateRunInventoryOptions {
  stateRoot: string;
  workRoot: string;
  runId: string;
  runAttempt: string | number;
  sha: string;
  baseSha?: string | undefined;
  ttlMs?: number | undefined;
  now?: (() => Date) | undefined;
  owner?: string | undefined;
  allowedExistingRunRootEntries?: readonly string[] | undefined;
}

export interface CreateRunInventoryResult {
  identity: NormalizedRunIdentity;
  paths: RunPaths;
  inventory: RunInventory;
  inventoryFile: string;
}

export function createRunInventory(options: CreateRunInventoryOptions): CreateRunInventoryResult {
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  const sha = validateGitSha(options.sha, "SHA kandidat");
  const baseSha = options.baseSha ? validateGitSha(options.baseSha, "SHA dasar") : undefined;
  const now = options.now ?? (() => new Date());
  const paths = deriveRunPaths({
    stateRoot: options.stateRoot,
    workRoot: options.workRoot,
    identity,
  });
  if (existsSync(paths.inventoryFile)) {
    const existing = readInventoryFile(paths.inventoryFile);
    if (existing.status !== "cleaned") {
      throw new RuntimeError(`Run ${identity.runKey} sudah memiliki inventaris aktif`);
    }
    rmSync(paths.inventoryFile, { force: true });
  }
  if (existsSync(paths.runRoot)) {
    const allowed = new Set(options.allowedExistingRunRootEntries ?? []);
    let allowedOnly = allowed.size > 0;
    let runRootStat: ReturnType<typeof lstatSync> | null = null;
    try {
      runRootStat = lstatSync(paths.runRoot);
    } catch {
      allowedOnly = false;
    }
    if (
      allowedOnly &&
      runRootStat &&
      (runRootStat.isSymbolicLink() || !runRootStat.isDirectory())
    ) {
      allowedOnly = false;
    }
    if (allowedOnly) {
      for (const entry of readdirSorted(paths.runRoot)) {
        if (!allowed.has(entry)) {
          allowedOnly = false;
          break;
        }
        try {
          const entryStat = lstatSync(path.join(paths.runRoot, entry));
          if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
            allowedOnly = false;
            break;
          }
        } catch {
          allowedOnly = false;
          break;
        }
      }
    }
    if (!allowedOnly) {
      throw new RuntimeError(`Direktori run ${identity.runKey} sudah ada tanpa inventaris bersih`);
    }
  }
  ensureDir(paths.stateRunDir, 0o700);
  const created = now();
  const inventory: RunInventory = {
    schemaVersion: 1,
    runId: identity.runId,
    runAttempt: identity.runAttempt,
    runKey: identity.runKey,
    sha,
    ...(baseSha ? { baseSha } : {}),
    createdAt: created.toISOString(),
    updatedAt: created.toISOString(),
    status: "prepared",
    lease: {
      ...defaultLease(created, options.ttlMs ?? DEFAULT_RUN_TTL_MS),
      ...(options.owner ? { owner: options.owner } : {}),
    },
    paths,
    resources: plannedRunResources(paths, identity),
    cleanupAttempts: 0,
  };
  atomicWriteJson(paths.inventoryFile, inventory, 0o600);
  return { identity, paths, inventory, inventoryFile: paths.inventoryFile };
}

export function registerResource(
  inventoryFile: string,
  resource: { kind: ResourceKind; id: string; metadata?: Record<string, unknown> | undefined },
  now: () => Date = () => new Date(),
): RunInventory {
  return updateInventory(
    inventoryFile,
    (inventory) => {
      const existingIndex = inventory.resources.findIndex(
        (item) => item.kind === resource.kind && item.id === resource.id,
      );
      if (existingIndex >= 0) {
        if (!resource.metadata) return inventory;
        const resources = [...inventory.resources];
        const existing = resources[existingIndex];
        if (existing) {
          resources[existingIndex] = {
            ...existing,
            metadata: { ...(existing.metadata ?? {}), ...resource.metadata },
          };
        }
        return { ...inventory, resources };
      }
      return {
        ...inventory,
        resources: [
          ...inventory.resources,
          {
            kind: resource.kind,
            id: resource.id,
            createdAt: now().toISOString(),
            ...(resource.metadata ? { metadata: resource.metadata } : {}),
          },
        ],
      };
    },
    now,
  );
}

export function setInventoryStatus(
  inventoryFile: string,
  status: InventoryStatus,
  now: () => Date = () => new Date(),
): RunInventory {
  return updateInventory(inventoryFile, (inventory) => ({ ...inventory, status }), now);
}

export function prepareRunDirectories(paths: RunPaths): void {
  const directories = [
    paths.runRoot,
    paths.workDir,
    paths.checkoutDir,
    paths.configDir,
    paths.runtimeDir,
    paths.homeDir,
    paths.aiPlaneHome,
    paths.tmpDir,
    paths.depsDir,
    paths.npmCacheDir,
    paths.pipCacheDir,
    paths.playwrightCacheDir,
    paths.trivyCacheDir,
    paths.quarantineDir,
    paths.cacheOverlayDir,
    paths.logsDir,
    paths.bindDir,
  ];
  for (const directory of directories) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      chmodSync(directory, 0o700);
    } catch {}
  }
  atomicWriteJson(
    safeJoin(paths.runRoot, ".ephemeral-run.json"),
    {
      schemaVersion: 1,
      runKey: paths.runKey,
      marker: "ephemeral-staging-run",
      createdAt: new Date().toISOString(),
    },
    0o600,
  );
}

export interface SyntheticSecrets {
  postgresPassword: string;
  lightragPostgresPassword: string;
  platformStorageAccessKey: string;
  platformStorageSecretKey: string;
  internalApiToken: string;
  lightragServiceToken: string;
  lightragSigningSecret: string;
  dukcapilIntegrationToken: string;
  dukcapilAdminPassword: string;
  dukcapilSessionSecret: string;
  dpmptspIntegrationToken: string;
  dpmptspAdminPassword: string;
  dpmptspSessionSecret: string;
  firecrawlPostgresPassword: string;
  firecrawlBullAuthKey: string;
  ppidIntegrationToken: string;
  ppidAdminPassword: string;
  ppidSessionSecret: string;
  platformAdminPassword: string;
}

export function generateSyntheticSecrets(): SyntheticSecrets {
  return {
    postgresPassword: randomToken(32),
    lightragPostgresPassword: randomToken(32),
    platformStorageAccessKey: `stg-${randomToken(16)}`,
    platformStorageSecretKey: randomToken(32),
    internalApiToken: randomToken(32),
    lightragServiceToken: randomToken(32),
    lightragSigningSecret: randomBytes(32).toString("base64"),
    dukcapilIntegrationToken: randomToken(32),
    dukcapilAdminPassword: randomToken(24),
    dukcapilSessionSecret: randomToken(32),
    dpmptspIntegrationToken: randomToken(32),
    dpmptspAdminPassword: randomToken(24),
    dpmptspSessionSecret: randomToken(32),
    firecrawlPostgresPassword: randomToken(32),
    firecrawlBullAuthKey: randomToken(32),
    ppidIntegrationToken: randomToken(32),
    ppidAdminPassword: randomToken(24),
    ppidSessionSecret: randomToken(32),
    platformAdminPassword: randomToken(24),
  };
}

export interface StagingEnvironmentOptions {
  identity: NormalizedRunIdentity;
  paths: RunPaths;
  sha: string;
  cacheRoot?: string | undefined;
  modelStorageRoot?: string | undefined;
  ports?: Record<string, number> | undefined;
  secrets?: SyntheticSecrets | undefined;
}

export interface StagingEnvironment {
  env: Record<string, string>;
  envFile: string;
  secrets: SyntheticSecrets;
  databaseNames: {
    platform: string;
    dukcapil: string;
    dpmptsp: string;
    firecrawl: string;
  };
  bucketName: string;
  indexSlot: string;
}

export function buildStagingEnvironment(options: StagingEnvironmentOptions): StagingEnvironment {
  const secrets = options.secrets ?? generateSyntheticSecrets();
  const prefix = options.identity.runKey.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const ports = options.ports ?? {};
  const databaseNames = {
    platform: `platform_${prefix}`,
    dukcapil: `dukcapil_${prefix}`,
    dpmptsp: `dpmptsp_${prefix}`,
    firecrawl: `firecrawl_${prefix}`,
  };
  const bucketName = `gemastik-${prefix}`;
  const cacheRoot = options.cacheRoot ?? "";
  const modelCache = path.join(cacheRoot, "entries", "models");
  const env: Record<string, string> = {
    COMPOSE_PROJECT_NAME: `gemastik-${prefix}`,
    NODE_ENV: "development",
    ENVIRONMENT: "test",
    PLATFORM_MCP_AGGREGATE_DEV: "true",
    GOV_AGENT_MCP_APPS_ENABLED: "true",
    GOV_AGENT_FORM_ENABLED: "true",
    GOV_AGENT_FORM_AI_ENABLED: "false",
    STAGING_RUN_ID: options.identity.runId,
    STAGING_RUN_ATTEMPT: options.identity.runAttempt,
    STAGING_RUN_KEY: options.identity.runKey,
    RELEASE_SHA: options.sha,
    AI_PLANE_RELEASE_SHA: options.sha,
    AI_PLANE_HOME: options.paths.aiPlaneHome,
    AI_PLANE_INDEX_SLOT: prefix,
    AI_PLANE_ENV_FILE: path.join(options.paths.configDir, "runtime.env"),
    AI_PLANE_UID: "1000",
    AI_PLANE_GID: "1000",
    AI_PLANE_ADAPTER_PORT: String(ports["ai-plane-adapter"] ?? 19621),
    FIRECRAWL_HOST_PORT: String(ports["firecrawl"] ?? 13002),
    PLATFORM_API_PORT: String(ports["platform-api"] ?? 14000),
    PLATFORM_WEB_PORT: String(ports["platform-web"] ?? 13000),
    PLATFORM_DB_PORT: String(ports["platform-db"] ?? 15432),
    PLATFORM_SEAWEEDFS_PORT: String(ports["platform-seaweedfs"] ?? 18333),
    PPID_API_PORT: String(ports["ppid-api"] ?? 14001),
    PPID_MCP_PORT: String(ports["ppid-mcp"] ?? 14101),
    PPID_WEB_PORT: String(ports["ppid-web"] ?? 15001),
    DUKCAPIL_API_PORT: String(ports["dukcapil-api"] ?? 14002),
    DUKCAPIL_MCP_PORT: String(ports["dukcapil-mcp"] ?? 14102),
    DPMPTSP_API_PORT: String(ports["dpmptsp-api"] ?? 14003),
    DPMPTSP_MCP_PORT: String(ports["dpmptsp-mcp"] ?? 14103),
    OLLAMA_BASE_URL: STAGING_OLLAMA_BASE_URL,
    AI_PLANE_OLLAMA_URL: STAGING_OLLAMA_BASE_URL,
    AI_PLANE_SERVICE_TOKEN: secrets.lightragServiceToken,
    AI_PLANE_SIGNING_SECRET: secrets.lightragSigningSecret,
    OLLAMA_MODEL: "gemma4:26b",
    OLLAMA_EMBEDDING_MODEL: "bge-m3",
    STAGING_OLLAMA_MODE: "host",
    STAGING_OLLAMA_TAGS_URL: STAGING_OLLAMA_TAGS_URL,
    MODEL_CACHE_ROOT: modelCache,
    PLATFORM_POSTGRES_VOLUME: `gemastik-${prefix}-platform-postgres`,
    PLATFORM_SEAWEEDFS_VOLUME: `gemastik-${prefix}-platform-seaweedfs`,
    POSTGRES_USER: "govagent",
    POSTGRES_PASSWORD: secrets.postgresPassword,
    POSTGRES_DB: databaseNames.platform,
    LIGHTRAG_POSTGRES_USER: "lightrag",
    LIGHTRAG_POSTGRES_PASSWORD: secrets.lightragPostgresPassword,
    LIGHTRAG_POSTGRES_DB: "lightrag",
    STORAGE_ACCESS_KEY: secrets.platformStorageAccessKey,
    STORAGE_SECRET_KEY: secrets.platformStorageSecretKey,
    INTERNAL_API_TOKEN: secrets.internalApiToken,
    LIGHTRAG_SERVICE_TOKEN: secrets.lightragServiceToken,
    LIGHTRAG_SIGNING_SECRET: secrets.lightragSigningSecret,
    LIGHTRAG_ADAPTER_URL: "http://lightrag-adapter:9621",
    FIRECRAWL_BASE_URL: "http://firecrawl-api:3002",
    DUKCAPIL_INTEGRATION_TOKEN: secrets.dukcapilIntegrationToken,
    DUKCAPIL_ADMIN_USERNAME: `admin_${prefix}`,
    DUKCAPIL_ADMIN_PASSWORD: secrets.dukcapilAdminPassword,
    DUKCAPIL_SESSION_SECRET: secrets.dukcapilSessionSecret,
    DUKCAPIL_DATABASE_URL: `sqlite:////data/${databaseNames.dukcapil}.db`,
    DUKCAPIL_MCP_ACCESS_TOKEN: `mcp-${randomToken(24)}`,
    DPMPTSP_INTEGRATION_TOKEN: secrets.dpmptspIntegrationToken,
    DPMPTSP_ADMIN_USERNAME: `admin_${prefix}`,
    DPMPTSP_ADMIN_PASSWORD: secrets.dpmptspAdminPassword,
    DPMPTSP_SESSION_SECRET: secrets.dpmptspSessionSecret,
    DPMPTSP_DATABASE_URL: `sqlite:////data/${databaseNames.dpmptsp}.db`,
    DPMPTSP_MCP_ACCESS_TOKEN: `mcp-${randomToken(24)}`,
    PPID_INTEGRATION_TOKEN: secrets.ppidIntegrationToken,
    PPID_ADMIN_USERNAME: `admin_${prefix}`,
    PPID_ADMIN_PASSWORD: secrets.ppidAdminPassword,
    PPID_SESSION_SECRET: secrets.ppidSessionSecret,
    PPID_DATABASE_URL: `sqlite:////var/lib/ppid/${databaseNames.platform}.db`,
    PPID_MCP_ACCESS_TOKEN: `mcp-${randomToken(24)}`,
    FIRECRAWL_POSTGRES_PASSWORD: secrets.firecrawlPostgresPassword,
    FIRECRAWL_BULL_AUTH_KEY: secrets.firecrawlBullAuthKey,
    BOOTSTRAP_ADMIN_NAME: "Staging Admin",
    BOOTSTRAP_ADMIN_PASSWORD: secrets.platformAdminPassword,
    BOOTSTRAP_ADMIN_EMAIL: `admin@${prefix}.staging.invalid`,
    BOOTSTRAP_INSTITUTION_NAME: "PPID",
    BOOTSTRAP_INSTITUTION_SLUG: "ppid",
    BOOTSTRAP_AGENT_NAME: "PPID Agent",
    STORAGE_BUCKET: bucketName,
    PLAYWRIGHT_BROWSERS_PATH: options.paths.playwrightCacheDir,
    PIP_CACHE_DIR: options.paths.pipCacheDir,
    NPM_CONFIG_CACHE: options.paths.npmCacheDir,
    TRIVY_CACHE_DIR: options.paths.trivyCacheDir,
  };
  const envFile = path.join(options.paths.configDir, "runtime.env");
  const envText = Object.entries(env)
    .filter(([key]) => /^[A-Z0-9_]+$/.test(key))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${quoteEnvValue(value)}`)
    .join("\n");
  atomicWriteFile(envFile, `${envText}\n`, { mode: 0o600 });
  atomicWriteFile(envFile.replace(/\.env$/, ".ai-plane.env"), `${envText}\n`, { mode: 0o600 });
  return {
    env,
    envFile,
    secrets,
    databaseNames,
    bucketName,
    indexSlot: prefix,
  };
}

function quoteEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

export interface ComposeOverrideDocument {
  component: "main" | "platform" | "ai-plane" | "firecrawl";
  baseFile: string;
  overrideFile: string;
  projectName: string;
}

export interface StagingOverrides {
  files: ComposeOverrideDocument[];
  overrideFiles: Record<string, string>;
}

export interface StagingComposeComponentPlan {
  component: ComposeOverrideDocument["component"];
  baseFile: string;
  overrideFile: string;
  projectName: string;
  projectSuffix: string;
  services: string[];
}

export interface StagingComposePlan {
  schemaVersion: 1;
  repoRoot: string;
  envFile: string;
  components: StagingComposeComponentPlan[];
}

export function stagingComposePlanFile(paths: RunPaths): string {
  return safeJoin(paths.configDir, "compose-plan.json");
}

function collectComposeServiceNames(absoluteFile: string, seen = new Set<string>()): string[] {
  const resolved = path.resolve(absoluteFile);
  if (seen.has(resolved) || !existsSync(resolved)) return [];
  seen.add(resolved);
  const parsed: unknown = parseYaml(readFileSync(resolved, "utf8"));
  if (!isRecord(parsed)) return [];
  const serviceNames = new Set<string>(
    isRecord(parsed["services"]) ? Object.keys(parsed["services"]) : [],
  );
  const includes = isUnknownArray(parsed["include"]) ? parsed["include"] : [];
  for (const include of includes) {
    const entry =
      typeof include === "string"
        ? include
        : isRecord(include) && typeof include["path"] === "string"
          ? include["path"]
          : "";
    if (!entry) continue;
    const included = path.resolve(path.dirname(resolved), entry);
    for (const name of collectComposeServiceNames(included, seen)) serviceNames.add(name);
  }
  return [...serviceNames].sort();
}

function validateServiceImageOverride(service: string, image: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(service)) {
    throw new RuntimeError(`Nama layanan Compose tidak valid untuk image map: ${service}`);
  }
  if (
    typeof image !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(image) ||
    image.includes("..")
  ) {
    throw new RuntimeError(`Referensi image Compose tidak valid untuk ${service}: ${image}`);
  }
  return image;
}

export function resolveComposeServiceImages(
  serviceImages: Record<string, string> | undefined,
): Record<string, string> {
  if (!serviceImages) return {};
  const result: Record<string, string> = {};
  for (const [service, image] of Object.entries(serviceImages)) {
    result[service] = validateServiceImageOverride(service, image);
  }
  return result;
}

function yamlKey(value: string): string {
  return /^[A-Za-z0-9_.-]+$/.test(value) ? value : JSON.stringify(value);
}

export function generateStagingOverrides(options: {
  repoRoot: string;
  paths: RunPaths;
  identity: NormalizedRunIdentity;
  environment: StagingEnvironment;
  hostIp?: string | undefined;
  serviceImages?: Record<string, string> | undefined;
  imageMap?: Record<string, string> | undefined;
}): StagingOverrides {
  const prefix = options.identity.runKey.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const ollamaHostIp =
    options.hostIp !== undefined
      ? validateStagingHostIpv4(options.hostIp)
      : resolveStagingHostIpv4(options.environment.env);
  const serviceImages = resolveComposeServiceImages({
    ...(options.imageMap ?? {}),
    ...(options.serviceImages ?? {}),
  });
  const projectName = `gemastik-${prefix}`;
  const includedFiles = ["compose.yml", "systems/ai-plane/compose.yml"]
    .map((relativePath) => safeJoin(options.repoRoot, relativePath))
    .filter((absolutePath) => existsSync(absolutePath));
  if (includedFiles.length === 0) {
    throw new RuntimeError("Berkas Compose staging tidak ditemukan");
  }
  const rootComposeFile = path.join(options.paths.configDir, "compose-root.yml");
  const rootLines = [
    `name: ${yamlKey(projectName)}`,
    "include:",
    ...includedFiles.map((file) => "  - path: " + JSON.stringify(file)),
    "networks:",
    "  default:",
    `    name: ${yamlKey(`${projectName}-default`)}`,
    "  staging-shared:",
    `    name: ${yamlKey(`${projectName}-shared`)}`,
  ];
  atomicWriteFile(rootComposeFile, `${rootLines.join("\n")}\n`, { mode: 0o600 });

  const baseServices = collectComposeServiceNames(rootComposeFile);
  if (baseServices.includes("ollama")) {
    throw new RuntimeIsolationError("Service ollama lokal tidak diizinkan pada staging host-only");
  }
  const effectiveServices = [...baseServices].sort();
  const servicePorts: Record<string, { envKey: string; target: number }> = {
    "platform-db": { envKey: "PLATFORM_DB_PORT", target: 5432 },
    "platform-seaweedfs-s3": { envKey: "PLATFORM_SEAWEEDFS_PORT", target: 8333 },
    "platform-api": { envKey: "PLATFORM_API_PORT", target: 4000 },
    "platform-web": { envKey: "PLATFORM_WEB_PORT", target: 3000 },
    "ppid-api": { envKey: "PPID_API_PORT", target: 8000 },
    "ppid-web": { envKey: "PPID_WEB_PORT", target: 8080 },
    "ppid-mcp-server": { envKey: "PPID_MCP_PORT", target: 8001 },
    "dukcapil-api": { envKey: "DUKCAPIL_API_PORT", target: 8000 },
    "dukcapil-mcp-server": { envKey: "DUKCAPIL_MCP_PORT", target: 8101 },
    "dpmptsp-api": { envKey: "DPMPTSP_API_PORT", target: 8000 },
    "dpmptsp-mcp-server": { envKey: "DPMPTSP_MCP_PORT", target: 8201 },
  };
  const overrideFile = path.join(options.paths.configDir, "override-main.yml");
  const overrideLines: string[] = ["services:"];
  for (const serviceName of baseServices) {
    overrideLines.push(
      `  ${yamlKey(serviceName)}:`,
      `    restart: "no"`,
      `    labels:`,
      `      gemastik.ephemeral.run: ${yamlKey(options.identity.runKey)}`,
      `    networks: !override`,
      `      - staging-shared`,
      `    extra_hosts: !override`,
      `      - "${STAGING_OLLAMA_HOST_ALIAS}:${ollamaHostIp}"`,
    );
    const image = serviceImages[serviceName];
    if (image) {
      overrideLines.push(
        "    image: " + JSON.stringify(image),
        `    pull_policy: never`,
        `    build: !reset null`,
      );
    }
    const port = servicePorts[serviceName];
    if (port) {
      overrideLines.push(
        `    ports: !override`,
        `      - "127.0.0.1:\${${port.envKey}:?${port.envKey} wajib port loopback}:${String(port.target)}"`,
      );
    }
    if (serviceName === "platform-api") {
      overrideLines.push(
        `    environment:`,
        `      NODE_ENV: development`,
        `      PLATFORM_MCP_AGGREGATE_DEV: "true"`,
      );
    }
    if (serviceName === "platform-web") {
      overrideLines.push(
        `    tmpfs: !override`,
        `      - "/tmp:size=768m,mode=1777"`,
        `      - "/usr/src/app/systems/platform/web/.next/cache:size=128m,mode=1777"`,
      );
    }
    if (serviceName === "firecrawl-api" || serviceName === "firecrawl-playwright") {
      overrideLines.push(`    environment:`, `      ALLOW_LOCAL_WEBHOOKS: "true"`);
    }
    if (serviceName === "lightrag-postgres" || serviceName === "lightrag-adapter") {
      overrideLines.push(
        `    environment:`,
        `      POSTGRES_HOST: lightrag-postgres`,
        `      POSTGRES_PORT: "5432"`,
        `      POSTGRES_USER: \${LIGHTRAG_POSTGRES_USER:?LIGHTRAG_POSTGRES_USER wajib}`,
        `      POSTGRES_PASSWORD: \${LIGHTRAG_POSTGRES_PASSWORD:?LIGHTRAG_POSTGRES_PASSWORD wajib}`,
        `      POSTGRES_DATABASE: \${LIGHTRAG_POSTGRES_DB:?LIGHTRAG_POSTGRES_DB wajib}`,
        `      POSTGRES_DB: \${LIGHTRAG_POSTGRES_DB:?LIGHTRAG_POSTGRES_DB wajib}`,
        `      POSTGRES_MAX_CONNECTIONS: "20"`,
      );
    }
    if (serviceName === "lightrag-postgres") {
      overrideLines.push(`    user: "0:0"`);
    }
    if (
      serviceName === "platform-db" ||
      serviceName === "ppid-db" ||
      serviceName === "lightrag-postgres" ||
      serviceName === "firecrawl-postgres"
    ) {
      overrideLines.push(
        `    healthcheck:`,
        `      test: !override`,
        `        - "CMD-SHELL"`,
        "        - " +
          JSON.stringify(
            'PGPASSWORD="$${POSTGRES_PASSWORD}" psql -h 127.0.0.1 -p 5432 -U "$${POSTGRES_USER}" -d "$${POSTGRES_DB}" -v ON_ERROR_STOP=1 -tAc "SELECT 1" | grep -qx 1',
          ),
        `      interval: 5s`,
        `      timeout: 5s`,
        `      retries: 20`,
        `      start_period: 5s`,
      );
    }
  }
  atomicWriteFile(overrideFile, `${overrideLines.join("\n")}\n`, { mode: 0o600 });

  const files: ComposeOverrideDocument[] = [
    {
      component: "main",
      baseFile: rootComposeFile,
      overrideFile,
      projectName,
    },
  ];
  const overrideFiles: Record<string, string> = { main: overrideFile };
  const components: StagingComposeComponentPlan[] = [
    {
      component: "main",
      baseFile: rootComposeFile,
      overrideFile,
      projectName,
      projectSuffix: "",
      services: effectiveServices,
    },
  ];
  const plan: StagingComposePlan = {
    schemaVersion: 1,
    repoRoot: path.resolve(options.repoRoot),
    envFile: options.environment.envFile,
    components,
  };
  atomicWriteJson(stagingComposePlanFile(options.paths), plan, 0o600);
  return { files, overrideFiles };
}

export function composeCommandParts(
  component: ComposeOverrideDocument,
  command: string[],
  envFile: string,
): { command: string; args: string[] } {
  const fileArgs = component.baseFile
    ? ["-f", component.baseFile, "-f", component.overrideFile]
    : ["-f", component.overrideFile];
  return {
    command: "docker",
    args: ["compose", "-p", component.projectName, "--env-file", envFile, ...fileArgs, ...command],
  };
}

export interface ValidateComposeConfigOptions {
  runRoot: string;
  approvedReadOnlyCacheRoots: string[];
  expectedProjectPrefix?: string | undefined;
}

export interface ComposeValidationResult {
  ok: boolean;
  errors: string[];
  services: string[];
  bindMounts: Array<{ service: string; source: string; target: string; readOnly: boolean }>;
}

function isHostSocketPath(value: string): boolean {
  const normalized = value.replace(/\\/g, "/").toLowerCase();
  return (
    normalized.includes("/var/run/docker.sock") ||
    normalized.includes("/run/docker.sock") ||
    normalized.includes("/run/podman/podman.sock") ||
    normalized.includes("/var/run/podman") ||
    normalized.endsWith("/docker.sock")
  );
}

function isProductionDataPath(source: string, modelStorageRoot = "/mnt/model-storage"): boolean {
  const normalized = path.resolve(source);
  const root = path.resolve(modelStorageRoot);
  if (!pathInside(root, normalized)) return false;
  const cacheRoot = path.join(root, "ci-cache");
  return !pathInside(cacheRoot, normalized);
}

export function parseComposeConfig(input: unknown): Record<string, unknown> {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      raw = parseYaml(input);
    }
  }
  if (!isRecord(raw)) throw new RuntimeIsolationError("Hasil docker compose config tidak valid");
  return raw;
}

export function validateComposeConfig(
  input: unknown,
  options: ValidateComposeConfigOptions,
): ComposeValidationResult {
  const errors: string[] = [];
  const bindMounts: ComposeValidationResult["bindMounts"] = [];
  let config: Record<string, unknown>;
  try {
    config = parseComposeConfig(input);
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      services: [],
      bindMounts,
    };
  }
  if (
    options.expectedProjectPrefix &&
    typeof config["name"] === "string" &&
    !config["name"].startsWith(options.expectedProjectPrefix)
  ) {
    errors.push(`Nama proyek Compose tidak unik untuk run: ${config["name"]}`);
  }
  const volumesTop = isRecord(config["volumes"]) ? config["volumes"] : {};
  for (const [name, definition] of Object.entries(volumesTop)) {
    if (isRecallExternal(definition)) {
      errors.push(`Volume eksternal tidak diizinkan: ${name}`);
    }
  }
  const networksTop = isRecord(config["networks"]) ? config["networks"] : {};
  for (const [name, definition] of Object.entries(networksTop)) {
    if (isRecallExternal(definition)) {
      errors.push(`Jaringan eksternal tidak diizinkan: ${name}`);
    }
  }
  const services = isRecord(config["services"]) ? config["services"] : {};
  const serviceNames = Object.keys(services).sort();
  for (const serviceName of serviceNames) {
    const serviceRaw = services[serviceName];
    if (!isRecord(serviceRaw)) {
      errors.push(`Definisi layanan tidak valid: ${serviceName}`);
      continue;
    }
    if (serviceRaw["privileged"] === true) {
      errors.push(`Layanan ${serviceName} tidak boleh privileged`);
    }
    for (const key of ["pid", "ipc", "uts", "userns_mode", "cgroup"]) {
      if (serviceRaw[key] === "host") {
        errors.push(`Layanan ${serviceName} tidak boleh memakai mode host pada ${key}`);
      }
    }
    if (serviceRaw["network_mode"] === "host" || serviceRaw["network_mode"] === "service:host") {
      errors.push(`Layanan ${serviceName} tidak boleh memakai network_mode host`);
    }
    if (serviceRaw["network_mode"] === "container") {
      errors.push(`Layanan ${serviceName} tidak boleh berbagi namespace container lain`);
    }
    const serviceNetworksRaw = serviceRaw["networks"];
    const serviceNetworks = isRecord(serviceNetworksRaw)
      ? Object.keys(serviceNetworksRaw)
      : isUnknownArray(serviceNetworksRaw)
        ? serviceNetworksRaw.filter((entry): entry is string => typeof entry === "string")
        : [];
    for (const networkName of serviceNetworks) {
      if (networkName !== "staging-shared") {
        errors.push(
          `Layanan ${serviceName} wajib hanya memakai jaringan staging-shared, ditemukan ${networkName}`,
        );
      }
    }
    const capAdd = isUnknownArray(serviceRaw["cap_add"]) ? serviceRaw["cap_add"] : [];
    if (capAdd.includes("ALL") || capAdd.includes("SYS_ADMIN")) {
      errors.push(`Layanan ${serviceName} tidak boleh menambah kapabilitas berbahaya`);
    }
    if (isUnknownArray(serviceRaw["devices"]) && serviceRaw["devices"].length > 0) {
      errors.push(`Layanan ${serviceName} tidak boleh memetakan device host langsung`);
    }
    const volumes = isUnknownArray(serviceRaw["volumes"]) ? serviceRaw["volumes"] : [];
    for (const volume of volumes) {
      const parsedVolume = parseComposeVolume(volume);
      if (!parsedVolume) {
        errors.push(`Volume layanan ${serviceName} tidak valid`);
        continue;
      }
      if (parsedVolume.type !== "bind") continue;
      const source = parsedVolume.source;
      const readOnly = parsedVolume.readOnly;
      bindMounts.push({
        service: serviceName,
        source,
        target: parsedVolume.target,
        readOnly,
      });
      if (isHostSocketPath(source) || isHostSocketPath(parsedVolume.target)) {
        errors.push(`Layanan ${serviceName} tidak boleh me-mount socket host: ${source}`);
        continue;
      }
      const normalizedSource = path.resolve(source);
      if (
        /(?:^|[\\/])\.ssh(?:[\\/]|$)/i.test(source) ||
        normalizedSource.toLowerCase().includes("docker.sock") ||
        source.startsWith("\\\\")
      ) {
        errors.push(`Layanan ${serviceName} me-mount jalur terlarang: ${source}`);
        continue;
      }
      const inRun = pathInside(options.runRoot, normalizedSource);
      const inApprovedCache = options.approvedReadOnlyCacheRoots.some((root) =>
        pathInside(root, normalizedSource),
      );
      if (!inRun && !(inApprovedCache && readOnly)) {
        errors.push(
          `Bind mount ${serviceName} di luar ruang run atau cache baca-saja yang disetujui: ${source}${inApprovedCache ? " (wajib read-only)" : ""}`,
        );
        continue;
      }
      if (isProductionDataPath(normalizedSource)) {
        errors.push(`Layanan ${serviceName} me-mount data produksi: ${source}`);
      }
    }
    const envFiles = isUnknownArray(serviceRaw["env_file"]) ? serviceRaw["env_file"] : [];
    for (const envFile of envFiles) {
      const envPath = isRecord(envFile)
        ? typeof envFile["path"] === "string"
          ? envFile["path"]
          : ""
        : typeof envFile === "string"
          ? envFile
          : "";
      if (envPath && !pathInside(options.runRoot, path.resolve(envPath))) {
        errors.push(`env_file layanan ${serviceName} harus berada di ruang run: ${envPath}`);
      }
    }
    const ports = isUnknownArray(serviceRaw["ports"]) ? serviceRaw["ports"] : [];
    for (const port of ports) {
      const hostIp = isRecord(port) && typeof port["host_ip"] === "string" ? port["host_ip"] : "";
      if (hostIp && hostIp !== "127.0.0.1" && hostIp !== "::1") {
        errors.push(`Port layanan ${serviceName} harus terikat loopback, ditemukan ${hostIp}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, services: serviceNames, bindMounts };
}

function isRecallExternal(value: unknown): boolean {
  return isRecord(value) && value["external"] === true;
}

function parseComposeVolume(
  value: unknown,
): { type: "bind" | "volume" | "tmpfs"; source: string; target: string; readOnly: boolean } | null {
  if (typeof value === "string") {
    const [source = "", target = "", mode = ""] = value.split(":");
    if (!source || !target) return null;
    if (source.startsWith("/") || source.startsWith(".") || source.startsWith("~")) {
      return {
        type: "bind",
        source,
        target,
        readOnly: /(?:^|,)ro(?:,|$)/.test(mode),
      };
    }
    return { type: "volume", source, target, readOnly: /(?:^|,)ro(?:,|$)/.test(mode) };
  }
  if (!isRecord(value)) return null;
  const typeRaw = typeof value["type"] === "string" ? value["type"] : "volume";
  const type = typeRaw === "bind" || typeRaw === "tmpfs" ? typeRaw : "volume";
  const source = typeof value["source"] === "string" ? value["source"] : "";
  const target = typeof value["target"] === "string" ? value["target"] : "";
  const readOnly = value["read_only"] === true || value["readonly"] === true;
  return { type, source, target, readOnly };
}

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string | undefined;
}

export interface CommandOptions {
  cwd?: string | undefined;
  env?: Record<string, string> | undefined;
  timeoutMs?: number | undefined;
  input?: string | undefined;
}

export interface CommandRunner {
  run(command: string, args: string[], options?: CommandOptions): CommandResult;
}

export const defaultCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      encoding: "utf8",
      timeout: options.timeoutMs,
      input: options.input,
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      status: result.status,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
      ...(result.error ? { error: result.error.message } : {}),
    };
  },
};

export function runChecked(
  runner: CommandRunner,
  command: string,
  args: string[],
  options: CommandOptions & { label?: string | undefined } = {},
): CommandResult {
  const result = runner.run(command, args, options);
  if (result.error || result.status !== 0) {
    const detail = result.error
      ? result.error
      : `${result.stdout}\n${result.stderr}`.trim().slice(-2000);
    throw new RuntimeError(
      `${options.label ?? command} gagal (kode ${String(result.status ?? "unknown")}): ${detail}`,
    );
  }
  return result;
}

export interface GpuInfo {
  index: number;
  uuid: string;
  name: string;
  memoryTotalMiB: number;
  memoryUsedMiB: number;
  memoryFreeMiB: number;
}

export function parseNvidiaSmiOutput(text: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 6) throw new RuntimeError(`Baris nvidia-smi tidak valid: ${line}`);
    const index = Number(parts[0]);
    const uuid = parts[1] ?? "";
    const name = parts[2] ?? "";
    const memoryTotalMiB = Number(parts[3]);
    const memoryUsedMiB = Number(parts[4]);
    const memoryFreeMiB = Number(parts[5]);
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      !uuid ||
      !name ||
      !Number.isFinite(memoryTotalMiB) ||
      !Number.isFinite(memoryUsedMiB) ||
      !Number.isFinite(memoryFreeMiB)
    ) {
      throw new RuntimeError(`Data GPU tidak valid: ${line}`);
    }
    gpus.push({ index, uuid, name, memoryTotalMiB, memoryUsedMiB, memoryFreeMiB });
  }
  return gpus;
}

export interface GpuPreflightOptions {
  requiredDeviceIds: string[];
  minFreeMemoryMiB: number;
  waitTimeoutMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  probe?: (() => string) | undefined;
  sleep?: ((milliseconds: number) => void) | undefined;
  now?: (() => number) | undefined;
}

export interface GpuPreflightResult {
  ok: boolean;
  reason?: string | undefined;
  gpus: GpuInfo[];
  selected: GpuInfo[];
  waitedMs: number;
}

function defaultNvidiaSmiProbe(): string {
  const result = spawnSync(
    "nvidia-smi",
    [
      "--query-gpu=index,uuid,name,memory.total,memory.used,memory.free",
      "--format=csv,noheader,nounits",
    ],
    { encoding: "utf8", timeout: 15_000 },
  );
  if (result.error || result.status !== 0) {
    throw new RuntimeError(
      `nvidia-smi gagal: ${result.error?.message ?? (result.stderr || `kode ${String(result.status)}`)}`,
    );
  }
  return result.stdout;
}

export function validateGpuDeviceSelection(ids: string[]): void {
  if (ids.length === 0) throw new RuntimeError("Pemilihan GPU eksplisit wajib diisi");
  if (ids.some((id) => !id.trim() || /^(?:all|any|\*)$/i.test(id) || id.includes(","))) {
    throw new RuntimeError("Pemetaan GPU harus berupa daftar perangkat eksplisit");
  }
}

export function waitForGpuAvailability(options: GpuPreflightOptions): GpuPreflightResult {
  validateGpuDeviceSelection(options.requiredDeviceIds);
  if (!Number.isFinite(options.minFreeMemoryMiB) || options.minFreeMemoryMiB < 0) {
    throw new RuntimeError("Batas VRAM bebas GPU tidak valid");
  }
  const probe = options.probe ?? defaultNvidiaSmiProbe;
  const sleep = options.sleep ?? sleepSync;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.waitTimeoutMs ?? 120_000;
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  const started = now();
  let lastGpus: GpuInfo[] = [];
  for (;;) {
    try {
      lastGpus = parseNvidiaSmiOutput(probe());
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
        gpus: lastGpus,
        selected: [],
        waitedMs: now() - started,
      };
    }
    const selected: GpuInfo[] = [];
    for (const id of options.requiredDeviceIds) {
      const found = lastGpus.find(
        (gpu) =>
          String(gpu.index) === id ||
          gpu.uuid === id ||
          gpu.uuid.toLowerCase() === id.toLowerCase(),
      );
      if (!found) {
        return {
          ok: false,
          reason: `GPU yang diminta tidak ditemukan: ${id}`,
          gpus: lastGpus,
          selected: [],
          waitedMs: now() - started,
        };
      }
      selected.push(found);
    }
    const busy = selected.filter((gpu) => gpu.memoryFreeMiB < options.minFreeMemoryMiB);
    if (busy.length === 0) {
      return {
        ok: true,
        gpus: lastGpus,
        selected,
        waitedMs: now() - started,
      };
    }
    const busyReason = `GPU sibuk: ${busy
      .map(
        (gpu) =>
          `${gpu.uuid} bebas ${String(gpu.memoryFreeMiB)} MiB < ${String(options.minFreeMemoryMiB)} MiB`,
      )
      .join("; ")}`;
    const elapsed = now() - started;
    if (elapsed >= timeoutMs) {
      return {
        ok: false,
        reason: `${busyReason}; melewati batas tunggu ${String(timeoutMs)} ms`,
        gpus: lastGpus,
        selected,
        waitedMs: elapsed,
      };
    }
    sleep(Math.min(pollIntervalMs, timeoutMs - elapsed));
  }
}

export function verifyGpuIdentity(
  expected: GpuInfo[],
  observed: GpuInfo[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (expected.length !== observed.length) {
    errors.push(
      `Jumlah GPU runtime ${String(observed.length)} tidak cocok dengan sewa ${String(expected.length)}`,
    );
  }
  const observedByUuid = new Map(observed.map((gpu) => [gpu.uuid, gpu]));
  for (const gpu of expected) {
    const actual = observedByUuid.get(gpu.uuid);
    if (!actual) {
      errors.push(`UUID GPU runtime tidak ditemukan: ${gpu.uuid}`);
      continue;
    }
    if (actual.name !== gpu.name) {
      errors.push(`Nama GPU runtime tidak cocok untuk ${gpu.uuid}`);
    }
    if (actual.memoryTotalMiB !== gpu.memoryTotalMiB) {
      errors.push(`Kapasitas VRAM GPU runtime tidak cocok untuk ${gpu.uuid}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface CleanupAdapter {
  removeComposeProject?(name: string, metadata?: Record<string, unknown>): boolean;
  removeContainer?(name: string): boolean;
  removeRunImages?(runKey: string): { removed: string[]; residue: string[] };
  removeBuilder?(name: string): boolean;
  removeImage?(reference: string): boolean;
  removeNetwork?(name: string): boolean;
  removeVolume?(name: string): boolean;
  removeJitRunner?(name: string): boolean;
  removeVm?(name: string): boolean;
  killProcess?(pid: number, runKey: string): boolean;
  removeTempAccount?(name: string): boolean;
  resourceExists?(kind: ResourceKind, id: string, metadata?: Record<string, unknown>): boolean;
  listRunResources?(runKey: string): Array<{ kind: ResourceKind; id: string }>;
  prepareRunRootDeletion?(input: {
    runRoot: string;
    runKey: string;
    protectedPaths: string[];
  }): void;
}

export const noopCleanupAdapter: CleanupAdapter = {
  removeComposeProject: () => false,
  removeContainer: () => false,
  removeBuilder: () => false,
  removeImage: () => false,
  removeNetwork: () => false,
  removeVolume: () => false,
  removeJitRunner: () => false,
  removeVm: () => false,
  killProcess: () => false,
  removeTempAccount: () => false,
  resourceExists: () => false,
  listRunResources: () => [],
};

export interface CleanupRunOptions {
  inventory: RunInventory;
  adapter?: CleanupAdapter | undefined;
  protectedPaths?: string[] | undefined;
  now?: (() => Date) | undefined;
}

export interface CleanupResult {
  ok: boolean;
  residue: string[];
  removed: string[];
  protectedIntact: boolean;
  cleanupAttempt: number;
  completedAt: string;
}

function canRemovePath(candidate: string, inventory: RunInventory): boolean {
  const runRoot = inventory.paths.runRoot;
  if (!pathInside(runRoot, candidate)) return false;
  if (path.resolve(candidate) === path.resolve(runRoot)) {
    return true;
  }
  return true;
}

function conflictsWithProtectedPath(candidate: string, protectedPaths: string[]): boolean {
  const resolved = path.resolve(candidate);
  return protectedPaths.some((protectedPath) => {
    const protectedResolved = path.resolve(protectedPath);
    return (
      resolved === protectedResolved ||
      pathInside(protectedResolved, resolved) ||
      pathInside(resolved, protectedResolved)
    );
  });
}

function removeOwnedPath(
  candidate: string,
  inventory: RunInventory,
  protectedPaths: string[],
): boolean {
  if (!canRemovePath(candidate, inventory)) {
    throw new RuntimeIsolationError(`Cleanup menolak path di luar ruang run: ${candidate}`);
  }
  if (conflictsWithProtectedPath(candidate, protectedPaths)) {
    throw new RuntimeIsolationError(`Cleanup menolak menghapus path terlindungi: ${candidate}`);
  }
  if (!existsSync(candidate)) return false;
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || stat.isFile()) {
    rmSync(candidate, { force: true });
  } else {
    rmSync(candidate, { recursive: true, force: true });
  }
  return true;
}

function removeResource(
  resource: RunResource,
  inventory: RunInventory,
  adapter: CleanupAdapter,
  protectedPaths: string[],
): boolean {
  switch (resource.kind) {
    case "directory":
    case "cachePath":
    case "quarantinePath":
    case "bindMount":
    case "file":
      return removeOwnedPath(resource.id, inventory, protectedPaths);
    case "composeProject":
      return adapter.removeComposeProject?.(resource.id, resource.metadata) ?? false;
    case "container":
      return adapter.removeContainer?.(resource.id) ?? false;
    case "builder":
      return adapter.removeBuilder?.(resource.id) ?? false;
    case "image":
      return adapter.removeImage?.(resource.id) ?? false;
    case "network":
      return adapter.removeNetwork?.(resource.id) ?? false;
    case "volume":
      return adapter.removeVolume?.(resource.id) ?? false;
    case "jitRunner":
      return adapter.removeJitRunner?.(resource.id) ?? false;
    case "vm":
      return adapter.removeVm?.(resource.id) ?? false;
    case "tempAccount":
      return adapter.removeTempAccount?.(resource.id) ?? false;
    case "process":
      return adapter.killProcess?.(Number(resource.id), inventory.runKey) ?? false;
    case "gpu":
    case "port":
    case "database":
    case "bucket":
    case "index":
      return false;
    default:
      return false;
  }
}

export function cleanupInventoryResources(options: CleanupRunOptions): CleanupResult {
  const { inventory } = options;
  const adapter = options.adapter ?? noopCleanupAdapter;
  const now = options.now ?? (() => new Date());
  const removed: string[] = [];
  const residue: string[] = [];
  const protectedPaths = (options.protectedPaths ?? []).map((item) => path.resolve(item));
  const protectedBefore = protectedPaths.map((item) => existsSync(item));
  const resources = inventory.resources;
  const externalKinds = new Set<ResourceKind>([
    "container",
    "builder",
    "image",
    "network",
    "volume",
    "jitRunner",
    "vm",
    "tempAccount",
  ]);
  const filesystemKinds = new Set<ResourceKind>([
    "directory",
    "cachePath",
    "quarantinePath",
    "bindMount",
    "file",
  ]);
  const ordered = [...resources].sort((left, right) => {
    const leftDir = left.kind === "directory" ? 1 : 0;
    const rightDir = right.kind === "directory" ? 1 : 0;
    if (leftDir !== rightDir) return leftDir - rightDir;
    if (left.kind === "directory" && right.kind === "directory") {
      return right.id.length - left.id.length;
    }
    return 0;
  });
  const removeResources = (list: readonly RunResource[]): void => {
    for (const resource of list) {
      try {
        if (removeResource(resource, inventory, adapter, protectedPaths)) {
          removed.push(`${resource.kind}:${resource.id}`);
        }
      } catch (error) {
        residue.push(
          `${resource.kind}:${resource.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };
  removeResources(ordered.filter((resource) => !filesystemKinds.has(resource.kind)));
  let filesystemAllowed = true;
  if (adapter.prepareRunRootDeletion) {
    try {
      adapter.prepareRunRootDeletion({
        runRoot: inventory.paths.runRoot,
        runKey: inventory.runKey,
        protectedPaths,
      });
    } catch (error) {
      filesystemAllowed = false;
      residue.push(
        `rootless-bind:${inventory.paths.runRoot}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (filesystemAllowed) {
    removeResources(ordered.filter((resource) => filesystemKinds.has(resource.kind)));
  }
  for (const resource of resources) {
    let present = false;
    if (
      resource.kind === "directory" ||
      resource.kind === "cachePath" ||
      resource.kind === "quarantinePath" ||
      resource.kind === "bindMount" ||
      resource.kind === "file"
    ) {
      present = existsSync(resource.id);
    } else if (externalKinds.has(resource.kind) && adapter.resourceExists) {
      present = adapter.resourceExists(resource.kind, resource.id, resource.metadata);
    } else if (
      (resource.kind === "composeProject" ||
        resource.kind === "database" ||
        resource.kind === "bucket" ||
        resource.kind === "index") &&
      adapter.resourceExists
    ) {
      present = adapter.resourceExists(resource.kind, resource.id, resource.metadata);
    }
    if (present) {
      const entry = `${resource.kind}:${resource.id}`;
      if (!residue.some((item) => item.startsWith(entry))) residue.push(entry);
    }
  }
  if (adapter.listRunResources) {
    const expectedIds = new Set(resources.map((item) => `${item.kind}:${item.id}`));
    for (const actual of adapter.listRunResources(inventory.runKey)) {
      const key = `${actual.kind}:${actual.id}`;
      if (expectedIds.has(key)) continue;
      if (actual.kind === "directory" && !pathInside(inventory.paths.runRoot, actual.id)) continue;
      residue.push(`residu-tidak-tercatat:${key}`);
    }
  }
  if (filesystemAllowed && existsSync(inventory.paths.runRoot)) {
    if (conflictsWithProtectedPath(inventory.paths.runRoot, protectedPaths)) {
      residue.push(`runRoot-terlindungi:${inventory.paths.runRoot}`);
    } else {
      try {
        rmSync(inventory.paths.runRoot, { recursive: true, force: true });
      } catch (error) {
        residue.push(
          `runRoot:${inventory.paths.runRoot}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  if (
    existsSync(inventory.paths.runRoot) &&
    !conflictsWithProtectedPath(inventory.paths.runRoot, protectedPaths)
  ) {
    residue.push(`runRoot:${inventory.paths.runRoot}`);
  }
  const protectedIntact = protectedPaths.every(
    (item, index) => !protectedBefore[index] || existsSync(item),
  );
  if (!protectedIntact) residue.push("protected-path:berubah");
  return {
    ok: residue.length === 0,
    residue: [...new Set(residue)],
    removed,
    protectedIntact,
    cleanupAttempt: inventory.cleanupAttempts + 1,
    completedAt: now().toISOString(),
  };
}

export interface CleanupEvidencePayload {
  schemaVersion: 1;
  runId: string;
  runAttempt: string;
  runKey: string;
  sha: string;
  cleanupAttempt: number;
  cleanedAt: string;
  ok: boolean;
  residue: string[];
  protectedIntact: boolean;
  inventoryDigest: string;
  removedCount: number;
}

export interface CleanupEvidence extends CleanupEvidencePayload {
  hmac: string;
}

function evidencePayloadFromInventory(
  inventory: RunInventory,
  result: CleanupResult,
): CleanupEvidencePayload {
  const summary = {
    runKey: inventory.runKey,
    sha: inventory.sha,
    resources: inventory.resources.map((resource) => ({
      kind: resource.kind,
      id: resource.id,
    })),
  };
  return {
    schemaVersion: 1,
    runId: inventory.runId,
    runAttempt: inventory.runAttempt,
    runKey: inventory.runKey,
    sha: inventory.sha,
    cleanupAttempt: result.cleanupAttempt,
    cleanedAt: result.completedAt,
    ok: result.ok,
    residue: result.residue,
    protectedIntact: result.protectedIntact,
    inventoryDigest: stableDigest(summary),
    removedCount: result.removed.length,
  };
}

export function signCleanupEvidence(
  payload: CleanupEvidencePayload,
  signingKey: string,
): CleanupEvidence {
  if (!signingKey) throw new RuntimeError("Kunci penandatangan bukti cleanup wajib diisi");
  const hmac = createHmac("sha256", signingKey).update(JSON.stringify(payload)).digest("hex");
  return { ...payload, hmac };
}

export function verifyCleanupEvidence(
  evidenceInput: unknown,
  signingKey: string,
  expected: {
    runId: string;
    runAttempt: string;
    sha: string;
  },
): { ok: boolean; errors: string[]; payload?: CleanupEvidencePayload | undefined } {
  const errors: string[] = [];
  if (!signingKey) return { ok: false, errors: ["Kunci verifikasi bukti cleanup wajib diisi"] };
  if (!isRecord(evidenceInput)) return { ok: false, errors: ["Bukti cleanup bukan object"] };
  const raw = evidenceInput;
  if (
    raw["schemaVersion"] !== 1 ||
    typeof raw["runId"] !== "string" ||
    typeof raw["runAttempt"] !== "string" ||
    typeof raw["runKey"] !== "string" ||
    typeof raw["sha"] !== "string" ||
    typeof raw["cleanupAttempt"] !== "number" ||
    typeof raw["cleanedAt"] !== "string" ||
    typeof raw["ok"] !== "boolean" ||
    !isUnknownArray(raw["residue"]) ||
    typeof raw["protectedIntact"] !== "boolean" ||
    typeof raw["inventoryDigest"] !== "string" ||
    typeof raw["removedCount"] !== "number" ||
    typeof raw["hmac"] !== "string"
  ) {
    return { ok: false, errors: ["Format bukti cleanup tidak valid"] };
  }
  const payload: CleanupEvidencePayload = {
    schemaVersion: 1,
    runId: raw["runId"],
    runAttempt: raw["runAttempt"],
    runKey: raw["runKey"],
    sha: raw["sha"],
    cleanupAttempt: raw["cleanupAttempt"],
    cleanedAt: raw["cleanedAt"],
    ok: raw["ok"],
    residue: raw["residue"].filter((item): item is string => typeof item === "string"),
    protectedIntact: raw["protectedIntact"],
    inventoryDigest: raw["inventoryDigest"],
    removedCount: raw["removedCount"],
  };
  const expectedHmac = createHmac("sha256", signingKey).update(JSON.stringify(payload)).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(raw["hmac"], "hex");
  } catch {
    return { ok: false, errors: ["HMAC bukti cleanup tidak valid"] };
  }
  if (provided.length !== expectedHmac.length || !timingSafeEqual(provided, expectedHmac)) {
    return { ok: false, errors: ["HMAC bukti cleanup tidak cocok"] };
  }
  if (payload.runId !== expected.runId) errors.push("runId bukti cleanup tidak cocok");
  if (payload.runAttempt !== expected.runAttempt)
    errors.push("runAttempt bukti cleanup tidak cocok");
  if (payload.sha !== expected.sha) errors.push("SHA bukti cleanup tidak cocok");
  if (!FULL_GIT_SHA.test(payload.sha)) errors.push("SHA bukti cleanup tidak valid");
  if (!payload.ok) errors.push("Bukti cleanup menandai kegagalan");
  if (payload.residue.length > 0) errors.push("Bukti cleanup masih memuat residu");
  if (!payload.protectedIntact) errors.push("Resource terproteksi tidak utuh");
  if (payload.runKey !== `${payload.runId}-${payload.runAttempt}`) {
    errors.push("runKey bukti cleanup tidak konsisten");
  }
  return { ok: errors.length === 0, errors, payload };
}

export function cleanupEvidenceFile(stateRoot: string, runKey: string): string {
  return safeJoin(stateRoot, "evidence", `${runKey}.json`);
}

export function writeCleanupEvidence(stateRoot: string, evidence: CleanupEvidence): string {
  const file = cleanupEvidenceFile(stateRoot, evidence.runKey);
  atomicWriteJson(file, evidence, 0o600);
  return file;
}

export function verifyCleanupEvidenceFile(options: {
  stateRoot: string;
  runKey: string;
  signingKey: string;
  expected: { runId: string; runAttempt: string; sha: string };
}): { ok: boolean; errors: string[]; evidence?: CleanupEvidence | undefined } {
  const file = cleanupEvidenceFile(options.stateRoot, options.runKey);
  if (!existsSync(file)) {
    return { ok: false, errors: [`Bukti cleanup tidak ditemukan: ${file}`] };
  }
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (error) {
    return {
      ok: false,
      errors: [`Bukti cleanup rusak: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  const verified = verifyCleanupEvidence(raw, options.signingKey, options.expected);
  if (!verified.ok || !verified.payload) return { ok: false, errors: verified.errors };
  const hmac = isRecord(raw) && typeof raw["hmac"] === "string" ? raw["hmac"] : "";
  return {
    ok: true,
    errors: [],
    evidence: { ...verified.payload, hmac },
  };
}

export interface FinalizeRunOptions {
  stateRoot: string;
  runKey: string;
  signingKey: string;
  adapter?: CleanupAdapter | undefined;
  protectedPaths?: string[] | undefined;
  now?: (() => Date) | undefined;
  hostLock?: HostLockHandle | undefined;
}

export function finalizeRun(options: FinalizeRunOptions): {
  evidence: CleanupEvidence;
  evidenceFile: string;
  cleanup: CleanupResult;
} {
  const now = options.now ?? (() => new Date());
  const inventoryFile = safeJoin(options.stateRoot, "runs", options.runKey, "inventory.json");
  if (!existsSync(inventoryFile)) {
    throw new RuntimeError(`Inventaris run tidak ditemukan untuk finalisasi: ${options.runKey}`);
  }
  const current = readInventoryFile(inventoryFile);
  if (current.status === "cleaned" && current.lastCleanupAt) {
    const existingEvidenceFile = cleanupEvidenceFile(options.stateRoot, current.runKey);
    if (existsSync(existingEvidenceFile)) {
      const verified = verifyCleanupEvidenceFile({
        stateRoot: options.stateRoot,
        runKey: current.runKey,
        signingKey: options.signingKey,
        expected: {
          runId: current.runId,
          runAttempt: current.runAttempt,
          sha: current.sha,
        },
      });
      if (verified.ok && verified.evidence?.ok) {
        if (options.hostLock) releaseHostLock(options.hostLock);
        return {
          evidence: verified.evidence,
          evidenceFile: existingEvidenceFile,
          cleanup: {
            ok: true,
            residue: [],
            removed: [],
            protectedIntact: true,
            cleanupAttempt: current.cleanupAttempts,
            completedAt: current.lastCleanupAt,
          },
        };
      }
    }
  }
  const inventory = updateInventory(
    inventoryFile,
    (current) => ({
      ...current,
      status: "cleaning",
    }),
    now,
  );
  const cleanup = cleanupInventoryResources({
    inventory,
    adapter: options.adapter,
    protectedPaths: options.protectedPaths,
    now,
  });
  const payload = evidencePayloadFromInventory(inventory, cleanup);
  const evidence = signCleanupEvidence(payload, options.signingKey);
  const evidenceFile = writeCleanupEvidence(options.stateRoot, evidence);
  updateInventory(
    inventoryFile,
    (current) => ({
      ...current,
      status: cleanup.ok ? "cleaned" : "failed",
      cleanupAttempts: cleanup.cleanupAttempt,
      lastCleanupAt: cleanup.completedAt,
      cleanupEvidence: evidenceFile,
    }),
    now,
  );
  const identity = validateRunIdentity(inventory.runId, inventory.runAttempt);
  if (!cleanup.ok) {
    quarantineHost({
      stateRoot: options.stateRoot,
      identity,
      sha: inventory.sha,
      reason: "Cleanup run gagal atau menyisakan residu",
      residue: cleanup.residue,
      now,
    });
  } else {
    const quarantine = getHostQuarantine(options.stateRoot);
    if (quarantine && quarantine.runKey === identity.runKey) {
      clearHostQuarantine(options.stateRoot);
    }
  }
  if (options.hostLock && cleanup.ok) releaseHostLock(options.hostLock);
  return { evidence, evidenceFile, cleanup };
}

export interface VerifyPromotionGateOptions {
  stateRoot: string;
  runId: string;
  runAttempt: string;
  sha: string;
  signingKey: string;
  checks: BuildCheckResult[];
  mainSha?: string | undefined;
  requireAssignment?: boolean | undefined;
  now?: (() => Date) | undefined;
}

export function verifyPromotionGate(options: VerifyPromotionGateOptions): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  try {
    validateGitSha(options.sha, "SHA kandidat");
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const quarantine = getHostQuarantine(options.stateRoot);
  if (quarantine) {
    errors.push(`Host dikarantina: ${quarantine.reason}`);
  }
  if (options.checks.length === 0) {
    errors.push("Daftar pemeriksaan wajib kosong");
  }
  for (const check of options.checks) {
    if (check.result !== "success") {
      errors.push(`Pemeriksaan ${check.name} tidak sukses: ${check.result}`);
    }
  }
  const cleanup = verifyCleanupEvidenceFile({
    stateRoot: options.stateRoot,
    runKey: identity.runKey,
    signingKey: options.signingKey,
    expected: {
      runId: options.runId,
      runAttempt: options.runAttempt,
      sha: options.sha,
    },
  });
  if (!cleanup.ok) errors.push(...cleanup.errors);
  if (
    options.requireAssignment === true ||
    existsSync(assignmentEvidenceFile(options.stateRoot, identity.runKey))
  ) {
    const assignment = verifyRunnerAssignmentEvidenceFile({
      stateRoot: options.stateRoot,
      runKey: identity.runKey,
      signingKey: options.signingKey,
      expected: {
        runId: options.runId,
        runAttempt: options.runAttempt,
        candidateSha: options.sha,
        ...(options.mainSha ? { mainSha: options.mainSha } : {}),
      },
    });
    if (!assignment.ok) errors.push(...assignment.errors);
  }
  if (cleanup.evidence && cleanup.evidence.cleanupAttempt > 1) {
    errors.push("Bukti cleanup berasal dari percobaan ulang setelah kegagalan");
  }
  const inventory = loadRunInventory(options.stateRoot, identity.runKey);
  if (!inventory) {
    errors.push("Inventaris run tidak ditemukan");
  } else if (inventory.status !== "cleaned") {
    errors.push(`Status inventaris belum bersih: ${inventory.status}`);
  }
  return { ok: errors.length === 0, errors };
}

export interface WatchdogOptions {
  stateRoot: string;
  signingKey: string;
  adapter?: CleanupAdapter | undefined;
  workRoot?: string | undefined;
  protectedPaths?: string[] | undefined;
  now?: (() => Date) | undefined;
  maxCleanupAttempts?: number | undefined;
}

export interface WatchdogReport {
  scanned: number;
  expired: string[];
  cleaned: string[];
  failed: string[];
  orphanDirectoriesRemoved: string[];
  hostQuarantined: boolean;
  errors: string[];
}

export function runWatchdog(options: WatchdogOptions): WatchdogReport {
  const now = options.now ?? (() => new Date());
  const adapter = options.adapter ?? noopCleanupAdapter;
  const errors: string[] = [];
  const expired: string[] = [];
  const cleaned: string[] = [];
  const failed: string[] = [];
  const orphanDirectoriesRemoved: string[] = [];
  const runsRoot = safeJoin(options.stateRoot, "runs");
  let scanned = 0;
  if (existsSync(runsRoot)) {
    for (const runKey of readdirSorted(runsRoot)) {
      const inventoryFile = safeJoin(runsRoot, runKey, "inventory.json");
      if (!existsSync(inventoryFile)) continue;
      scanned += 1;
      let inventory: RunInventory;
      try {
        inventory = readInventoryFile(inventoryFile);
      } catch (error) {
        failed.push(runKey);
        errors.push(
          `Inventaris ${runKey} rusak: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      if (inventory.status === "cleaned") continue;
      const stale =
        leaseIsExpired(inventory, now()) ||
        inventory.status === "failed" ||
        (inventory.status === "prepared" &&
          now().getTime() - Date.parse(inventory.createdAt) > DEFAULT_RUN_TTL_MS);
      if (!stale) continue;
      expired.push(runKey);
      try {
        const result = finalizeRun({
          stateRoot: options.stateRoot,
          runKey,
          signingKey: options.signingKey,
          adapter,
          protectedPaths: options.protectedPaths,
          now: options.now,
        });
        if (result.cleanup.ok) {
          cleaned.push(runKey);
        } else {
          failed.push(runKey);
          errors.push(`Cleanup ${runKey} menyisakan residu: ${result.cleanup.residue.join(", ")}`);
        }
      } catch (error) {
        failed.push(runKey);
        errors.push(
          `Cleanup ${runKey} gagal: ${error instanceof Error ? error.message : String(error)}`,
        );
        try {
          quarantineHost({
            stateRoot: options.stateRoot,
            identity: validateRunIdentity(inventory.runId, inventory.runAttempt),
            sha: inventory.sha,
            reason: "Watchdog gagal membersihkan run",
            now,
          });
        } catch {}
      }
    }
  }
  if (options.workRoot && existsSync(options.workRoot)) {
    const inventoryKeys = new Set(existsSync(runsRoot) ? readdirSorted(runsRoot) : []);
    for (const name of readdirSorted(options.workRoot)) {
      const candidate = safeJoin(options.workRoot, name);
      const markerFile = path.join(candidate, ".ephemeral-run.json");
      if (!existsSync(markerFile)) continue;
      if (inventoryKeys.has(name)) {
        const inventory = loadRunInventory(options.stateRoot, name);
        if (inventory && inventory.status !== "cleaned") continue;
      }
      try {
        const marker: unknown = readJsonFile(markerFile);
        if (
          isRecord(marker) &&
          marker["marker"] === "ephemeral-staging-run" &&
          typeof marker["runKey"] === "string"
        ) {
          rmSync(candidate, { recursive: true, force: true });
          orphanDirectoriesRemoved.push(candidate);
        }
      } catch (error) {
        errors.push(
          `Gagal membersihkan direktori yatim ${candidate}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  if (isHostLockStale(options.stateRoot, now)) {
    errors.push("Kunci host kedaluwarsa memerlukan rekonsiliasi supervisor");
  }
  return {
    scanned,
    expired,
    cleaned,
    failed,
    orphanDirectoriesRemoved,
    hostQuarantined: getHostQuarantine(options.stateRoot) !== null,
    errors,
  };
}

export interface ProvisionContext {
  identity: NormalizedRunIdentity;
  inventory: RunInventory;
  inventoryFile: string;
  paths: RunPaths;
  environment: StagingEnvironment;
  overrides: StagingOverrides;
  repoRoot: string;
  runner: CommandRunner;
  registerResource: (
    kind: ResourceKind,
    id: string,
    metadata?: Record<string, unknown>,
  ) => RunInventory;
}

export interface RuntimeBackend {
  provision(context: ProvisionContext): void;
  validate?(context: ProvisionContext, composeConfig: unknown): ComposeValidationResult;
}

export const preparationOnlyBackend: RuntimeBackend = {
  provision() {
    return;
  },
};

export interface DockerRuntimeBackendOptions {
  deferComposeStart?: boolean | undefined;
}

export function createDockerRuntimeBackend(
  options: DockerRuntimeBackendOptions = {},
): RuntimeBackend {
  return {
    validate(context, composeConfig) {
      return validateComposeConfig(composeConfig, {
        runRoot: context.paths.runRoot,
        approvedReadOnlyCacheRoots: [
          context.environment.env["MODEL_CACHE_ROOT"] ?? "",
          context.repoRoot,
        ].filter(Boolean),
      });
    },
    provision(context) {
      const approvedReadOnlyCacheRoots = [
        context.environment.env["MODEL_CACHE_ROOT"] ?? "",
        context.repoRoot,
      ].filter(Boolean);
      for (const composeFile of context.overrides.files) {
        const files = composeFile.baseFile
          ? [composeFile.baseFile, composeFile.overrideFile]
          : [composeFile.overrideFile];
        context.registerResource("composeProject", composeFile.projectName, {
          component: composeFile.component,
          files,
          envFile: context.environment.envFile,
          cwd: context.repoRoot,
        });
        if (options.deferComposeStart) continue;
        const parts = composeCommandParts(
          composeFile,
          ["config", "--format", "json"],
          context.environment.envFile,
        );
        const configResult = runChecked(context.runner, parts.command, parts.args, {
          cwd: context.repoRoot,
          env: context.environment.env,
          timeoutMs: 120_000,
          label: `docker compose config ${composeFile.component}`,
        });
        const validation = validateComposeConfig(configResult.stdout, {
          runRoot: context.paths.runRoot,
          approvedReadOnlyCacheRoots,
        });
        if (!validation.ok) {
          throw new RuntimeIsolationError(validation.errors.join("; "));
        }
        const upParts = composeCommandParts(
          composeFile,
          ["up", "-d", "--no-build", "--wait", "--wait-timeout", "600", "--remove-orphans"],
          context.environment.envFile,
        );
        runChecked(context.runner, upParts.command, upParts.args, {
          cwd: context.repoRoot,
          env: context.environment.env,
          timeoutMs: 900_000,
          label: `docker compose up ${composeFile.component}`,
        });
      }
    },
  };
}

export interface StartRunOptions {
  stateRoot: string;
  workRoot: string;
  repoRoot?: string | undefined;
  cacheRoot?: string | undefined;
  modelStorageRoot?: string | undefined;
  runId: string;
  runAttempt: string | number;
  sha: string;
  baseSha?: string | undefined;
  mode?: "warm" | "cold" | undefined;
  ttlMs?: number | undefined;
  hostLockTtlMs?: number | undefined;
  owner?: string | undefined;
  now?: (() => Date) | undefined;
  allowedExistingRunRootEntries?: readonly string[] | undefined;
  secrets?: SyntheticSecrets | undefined;
  ports?: Record<string, number> | undefined;
  hostIp?: string | undefined;
  backend?: RuntimeBackend | undefined;
  runner?: CommandRunner | undefined;
  gpu?:
    | {
        requiredDeviceIds: string[];
        minFreeMemoryMiB: number;
        waitTimeoutMs?: number | undefined;
        pollIntervalMs?: number | undefined;
        probe?: (() => string) | undefined;
        sleep?: ((milliseconds: number) => void) | undefined;
      }
    | undefined;
  cacheCapacity?: Partial<EnsureCacheCapacityOptions> | undefined;
  verifyGpuAfterStart?: (selected: GpuInfo[]) => GpuInfo[] | undefined;
}

export interface StartedRun {
  identity: NormalizedRunIdentity;
  paths: RunPaths;
  inventory: RunInventory;
  inventoryFile: string;
  environment: StagingEnvironment;
  overrides: StagingOverrides;
  hostLock: HostLockHandle;
  gpu?: GpuInfo[] | undefined;
  cacheCapacity?: unknown;
}

export function createPreparedRun(options: StartRunOptions): StartedRun {
  const now = options.now ?? (() => new Date());
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  const sha = validateGitSha(options.sha, "SHA kandidat");
  if (options.baseSha) validateGitSha(options.baseSha, "SHA dasar");
  const quarantine = getHostQuarantine(options.stateRoot);
  if (quarantine) {
    throw new RuntimeError(
      `Host dikarantina sejak ${quarantine.quarantinedAt}: ${quarantine.reason}. Bersihkan residu sebelum provisioning baru.`,
    );
  }
  const cacheRoot = options.cacheRoot;
  if (cacheRoot) {
    const capacity = ensureCacheCapacity({
      ...options.cacheCapacity,
      cacheRoot,
      modelStorageRoot: options.modelStorageRoot ?? options.cacheCapacity?.modelStorageRoot,
      mode: options.mode ?? options.cacheCapacity?.mode ?? "warm",
      probe: options.cacheCapacity?.probe ?? defaultDiskSpaceProbe,
    });
    if (!capacity.ok) {
      throw new RuntimeError(capacity.reason ?? "Kapasitas cache tidak mencukupi");
    }
  }
  const hostLock = acquireHostLock({
    stateRoot: options.stateRoot,
    runKey: identity.runKey,
    owner: options.owner,
    ttlMs: options.hostLockTtlMs,
    now,
  });
  let createdInventoryFile: string | undefined;
  try {
    const created = createRunInventory({
      stateRoot: options.stateRoot,
      workRoot: options.workRoot,
      runId: identity.runId,
      runAttempt: identity.runAttempt,
      sha,
      baseSha: options.baseSha,
      ttlMs: options.ttlMs,
      now,
      owner: options.owner,
      ...(options.allowedExistingRunRootEntries
        ? { allowedExistingRunRootEntries: options.allowedExistingRunRootEntries }
        : {}),
    });
    createdInventoryFile = created.inventoryFile;
    prepareRunDirectories(created.paths);
    const environment = buildStagingEnvironment({
      identity,
      paths: created.paths,
      sha,
      cacheRoot,
      modelStorageRoot: options.modelStorageRoot,
      ports: options.ports,
      secrets: options.secrets,
    });
    const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
    const overrides = generateStagingOverrides({
      repoRoot,
      paths: created.paths,
      identity,
      environment,
      ...(options.hostIp !== undefined ? { hostIp: options.hostIp } : {}),
    });
    const preparedInventory = setInventoryStatus(created.inventoryFile, "prepared", now);
    return {
      identity,
      paths: created.paths,
      inventory: preparedInventory,
      inventoryFile: created.inventoryFile,
      environment,
      overrides,
      hostLock,
    };
  } catch (error) {
    if (createdInventoryFile && existsSync(createdInventoryFile)) {
      try {
        setInventoryStatus(createdInventoryFile, "failed", now);
      } catch {}
    }
    releaseHostLock(hostLock);
    throw error;
  }
}

export interface ProvisionPreparedRunOptions {
  stateRoot: string;
  backend: RuntimeBackend;
  runner?: CommandRunner | undefined;
  gpu?: StartRunOptions["gpu"];
  verifyGpuAfterStart?: StartRunOptions["verifyGpuAfterStart"];
  repoRoot?: string | undefined;
  now?: (() => Date) | undefined;
  releaseHostLockOnError?: boolean | undefined;
}

export function provisionPreparedRun(
  started: StartedRun,
  options: ProvisionPreparedRunOptions,
): StartedRun {
  const now = options.now ?? (() => new Date());
  const runner = options.runner ?? defaultCommandRunner;
  const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
  const quarantine = getHostQuarantine(options.stateRoot);
  if (quarantine) {
    if (options.releaseHostLockOnError !== false) releaseHostLock(started.hostLock);
    throw new RuntimeError(
      `Host dikarantina sejak ${quarantine.quarantinedAt}: ${quarantine.reason}. Bersihkan residu sebelum provisioning baru.`,
    );
  }
  try {
    if (options.gpu) {
      const preflight = waitForGpuAvailability({
        requiredDeviceIds: options.gpu.requiredDeviceIds,
        minFreeMemoryMiB: options.gpu.minFreeMemoryMiB,
        waitTimeoutMs: options.gpu.waitTimeoutMs,
        pollIntervalMs: options.gpu.pollIntervalMs,
        probe: options.gpu.probe,
        sleep: options.gpu.sleep,
        now: () => now().getTime(),
      });
      if (!preflight.ok) throw new RuntimeError(preflight.reason ?? "GPU tidak tersedia");
    }
    const inventory = setInventoryStatus(started.inventoryFile, "provisioning", now);
    const context: ProvisionContext = {
      identity: started.identity,
      inventory,
      inventoryFile: started.inventoryFile,
      paths: started.paths,
      environment: started.environment,
      overrides: started.overrides,
      repoRoot,
      runner,
      registerResource: (kind, id, metadata) =>
        registerResource(
          started.inventoryFile,
          { kind, id, ...(metadata ? { metadata } : {}) },
          now,
        ),
    };
    options.backend.provision(context);
    let gpuSelected: GpuInfo[] | undefined;
    if (options.gpu) {
      const gpu = waitForGpuAvailability({
        requiredDeviceIds: options.gpu.requiredDeviceIds,
        minFreeMemoryMiB: options.gpu.minFreeMemoryMiB,
        probe: options.gpu.probe,
        sleep: options.gpu.sleep,
        now: () => now().getTime(),
      });
      if (!gpu.ok) throw new RuntimeError(gpu.reason ?? "GPU tidak tersedia");
      gpuSelected = gpu.selected;
      if (options.verifyGpuAfterStart) {
        const observed = options.verifyGpuAfterStart(gpu.selected);
        if (observed) {
          const identityCheck = verifyGpuIdentity(gpu.selected, observed);
          if (!identityCheck.ok) {
            throw new RuntimeIsolationError(identityCheck.errors.join("; "));
          }
        }
      }
    }
    const ready = setInventoryStatus(started.inventoryFile, "ready", now);
    return {
      ...started,
      inventory: ready,
      ...(gpuSelected ? { gpu: gpuSelected } : {}),
    };
  } catch (error) {
    try {
      setInventoryStatus(started.inventoryFile, "failed", now);
    } catch {}
    if (options.releaseHostLockOnError !== false) releaseHostLock(started.hostLock);
    throw error;
  }
}

export function cancelRunLease(options: {
  stateRoot: string;
  runKey: string;
  now?: (() => Date) | undefined;
}): RunInventory {
  const now = options.now ?? (() => new Date());
  const inventoryFile = safeJoin(options.stateRoot, "runs", options.runKey, "inventory.json");
  return updateInventory(
    inventoryFile,
    (inventory) => ({
      ...inventory,
      lease: {
        ...inventory.lease,
        heartbeatAt: now().toISOString(),
        expiresAt: now().toISOString(),
      },
    }),
    now,
  );
}

export function startRun(options: StartRunOptions): StartedRun {
  const prepared = createPreparedRun(options);
  const now = options.now ?? (() => new Date());
  return provisionPreparedRun(prepared, {
    stateRoot: options.stateRoot,
    backend: options.backend ?? preparationOnlyBackend,
    runner: options.runner ?? defaultCommandRunner,
    ...(options.gpu ? { gpu: options.gpu } : {}),
    ...(options.verifyGpuAfterStart ? { verifyGpuAfterStart: options.verifyGpuAfterStart } : {}),
    repoRoot: options.repoRoot ?? process.cwd(),
    now,
  });
}

export interface FinishRunOptions extends FinalizeRunOptions {
  checksPassed?: boolean | undefined;
  checks?: BuildCheckResult[] | undefined;
  buildMetadataPath?: string | undefined;
  publishBuildCache?: boolean | undefined;
  expectedBuild?:
    | {
        targetId: string;
        platform: string;
        imageDigest: string;
      }
    | undefined;
  cacheRoot?: string | undefined;
}

export function finishRun(options: FinishRunOptions): {
  evidence: CleanupEvidence;
  evidenceFile: string;
  cleanup: CleanupResult;
  publishedCacheKeys: string[];
} {
  const inventory = loadRunInventory(options.stateRoot, options.runKey);
  if (!inventory) throw new RuntimeError(`Inventaris run tidak ditemukan: ${options.runKey}`);
  const publishedCacheKeys: string[] = [];
  if (
    options.publishBuildCache &&
    options.checksPassed === true &&
    options.buildMetadataPath &&
    options.cacheRoot &&
    options.expectedBuild
  ) {
    if (options.checks !== undefined) {
      const failed = options.checks.filter((check) => check.result !== "success");
      if (failed.length > 0) {
        throw new Error(
          `Cache build tidak boleh diterbitkan karena pemeriksaan gagal: ${failed
            .map((check) => `${check.name}=${check.result}`)
            .join(", ")}`,
        );
      }
    }
    const manifest = publishBuildCache({
      cacheRoot: options.cacheRoot,
      quarantineRoot: inventory.paths.quarantineDir,
      allowedExportRoots: [inventory.paths.cacheOverlayDir],
      metadataPath: options.buildMetadataPath,
      checksPassed: options.checksPassed,
      checks: options.checks,
      expected: {
        runId: inventory.runId,
        runAttempt: inventory.runAttempt,
        sha: inventory.sha,
        targetId: options.expectedBuild.targetId,
        platform: options.expectedBuild.platform,
        imageDigest: options.expectedBuild.imageDigest,
      },
      now: options.now,
    });
    publishedCacheKeys.push(manifest.key);
  }
  const finalized = finalizeRun(options);
  return { ...finalized, publishedCacheKeys };
}

export interface DockerCleanupAdapterOptions {
  runner?: CommandRunner | undefined;
  protectedPaths?: string[] | undefined;
  removeVm?: ((name: string) => boolean) | undefined;
  removeJitRunner?: ((id: string) => boolean) | undefined;
  resourceExists?:
    ((kind: ResourceKind, id: string, metadata?: Record<string, unknown>) => boolean) | undefined;
}

const ROOTLESS_CLEANUP_IMAGE =
  "postgres@sha256:589f3b24f30e60a2b33f79543ed51c8f897589bcde5c59f4dc0e814551eeeb0f";

function commandFailure(result: CommandResult): string {
  const detail = (result.stderr || result.stdout || "gagal").trim().slice(-500);
  return `${detail || "gagal"} (kode ${String(result.status ?? "unknown")}${result.error ? `: ${result.error}` : ""})`;
}

function hasMountAtOrUnder(runRoot: string): boolean {
  if (process.platform !== "linux") return false;
  let raw: string;
  try {
    raw = readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    throw new RuntimeError("Mountinfo host tidak dapat dibaca untuk verifikasi cleanup");
  }
  for (const line of raw.split(/\r?\n/)) {
    const fields = line.trim().split(" ");
    const mountPointRaw = fields[4];
    if (!mountPointRaw) continue;
    const mountPoint = mountPointRaw
      .replace(/\\040/g, " ")
      .replace(/\\011/g, "\t")
      .replace(/\\012/g, "\n")
      .replace(/\\134/g, "\\");
    if (mountPoint === runRoot || pathInside(runRoot, mountPoint)) return true;
  }
  return false;
}

export function cleanupRootlessBindMounts(options: {
  runner: CommandRunner;
  runRoot: string;
  runKey: string;
  protectedPaths: readonly string[];
}): void {
  if (!/^[1-9][0-9]*-[1-9][0-9]*$/.test(options.runKey)) {
    throw new RuntimeError("runKey cleanup rootless tidak valid");
  }
  const runRoot = path.resolve(options.runRoot);
  if (!path.isAbsolute(options.runRoot) || !existsSync(runRoot)) return;
  if (conflictsWithProtectedPath(runRoot, [...options.protectedPaths])) {
    throw new RuntimeError("Run root bersinggungan dengan path terlindungi");
  }
  const rootStat = lstatSync(runRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new RuntimeError("Run root cleanup harus direktori reguler tanpa symlink");
  }
  if (realpathSync(runRoot) !== runRoot) {
    throw new RuntimeError("Run root cleanup tidak boleh melewati symlink");
  }
  if (hasMountAtOrUnder(runRoot)) {
    throw new RuntimeError("Terdapat mount di bawah run root cleanup");
  }
  const relativeTargets = [
    "ai-plane-home/data/firecrawl-postgres",
    `ai-plane-home/data/index-slots/${options.runKey}/postgres`,
    `ai-plane-home/data/index-slots/${options.runKey}/lightrag`,
    "ai-plane-home/data/mineru-api",
  ].filter((relative) => {
    const target = path.join(runRoot, relative);
    if (!existsSync(target) && !lstatIfPresent(target)) return false;
    const stat = lstatIfPresent(target);
    if (!stat) return false;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new RuntimeError(`Target cleanup rootless tidak aman: ${relative}`);
    }
    if (realpathSync(target) !== target || !pathInside(runRoot, target)) {
      throw new RuntimeError(`Target cleanup rootless keluar dari run root: ${relative}`);
    }
    if (conflictsWithProtectedPath(target, [...options.protectedPaths])) {
      throw new RuntimeError(`Target cleanup rootless terlindungi: ${relative}`);
    }
    return true;
  });
  if (relativeTargets.length === 0) return;

  const docker = (args: string[], timeoutMs = 30_000): CommandResult =>
    options.runner.run("docker", args, { timeoutMs });
  const info = docker(["info", "--format", "{{json .SecurityOptions}}"]);
  if (info.status !== 0 || !info.stdout.includes("name=rootless")) {
    throw new RuntimeError(
      `Docker cleanup rootless tidak dapat diverifikasi: ${commandFailure(info)}`,
    );
  }
  const running = docker(["ps", "-q"]);
  if (running.status !== 0) {
    throw new RuntimeError(`Daftar container aktif gagal dibaca: ${commandFailure(running)}`);
  }
  if (running.stdout.trim().length > 0) {
    throw new RuntimeError("Container rootless masih aktif sehingga cleanup dibatalkan");
  }
  const image = docker(["image", "inspect", ROOTLESS_CLEANUP_IMAGE]);
  if (image.status !== 0) {
    throw new RuntimeError(`Image helper cleanup tidak tersedia: ${commandFailure(image)}`);
  }
  const helper = docker(
    [
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--user",
      "0:0",
      "--no-healthcheck",
      "--security-opt",
      "no-new-privileges=true",
      "--cap-drop",
      "ALL",
      "--cap-add",
      "DAC_OVERRIDE",
      "--cap-add",
      "FOWNER",
      "--mount",
      `type=bind,src=${runRoot},dst=/var/lib/postgresql/data,bind-recursive=disabled,bind-propagation=rprivate`,
      "--workdir",
      "/var/lib/postgresql/data",
      "--entrypoint",
      "/bin/sh",
      ROOTLESS_CLEANUP_IMAGE,
      "-eu",
      "-c",
      'rm -rf -- "$@"; for p do test ! -e "$p" && test ! -L "$p" || exit 1; done',
      "cleanup",
      ...relativeTargets,
    ],
    130_000,
  );
  if (helper.status !== 0) {
    throw new RuntimeError(`Helper cleanup rootless gagal: ${commandFailure(helper)}`);
  }
  for (const relative of relativeTargets) {
    const target = path.join(runRoot, relative);
    if (existsSync(target) || lstatIfPresent(target)) {
      throw new RuntimeError(`Target cleanup rootless masih tersisa: ${relative}`);
    }
  }
}

function lstatIfPresent(target: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

export function createDockerCleanupAdapter(
  options: DockerCleanupAdapterOptions = {},
): CleanupAdapter {
  const runner = options.runner ?? defaultCommandRunner;
  const run = (args: string[]): boolean => {
    const result = runner.run("docker", args, { timeoutMs: 60_000 });
    return result.status === 0;
  };
  const inspect = (args: string[]): boolean => {
    const result = runner.run("docker", args, { timeoutMs: 30_000 });
    return result.status === 0;
  };
  return {
    prepareRunRootDeletion: (input) => {
      cleanupRootlessBindMounts({
        runner,
        runRoot: input.runRoot,
        runKey: input.runKey,
        protectedPaths: input.protectedPaths,
      });
    },
    removeComposeProject: (name, metadata) => {
      const files = isUnknownArray(metadata?.["files"])
        ? metadata["files"].filter((item): item is string => typeof item === "string")
        : [];
      const envFile = typeof metadata?.["envFile"] === "string" ? metadata["envFile"] : "";
      const cwd = typeof metadata?.["cwd"] === "string" ? metadata["cwd"] : undefined;
      const args = ["compose", "-p", name];
      if (envFile) args.push("--env-file", envFile);
      for (const file of files) args.push("-f", file);
      args.push("down", "--volumes", "--remove-orphans", "--rmi", "local");
      const result = runner.run("docker", args, { cwd, timeoutMs: 180_000 });
      return result.status === 0;
    },
    removeContainer: (name) => run(["rm", "-f", "-v", name]),
    removeRunImages: (runKey) => {
      const removed: string[] = [];
      const residue: string[] = [];
      if (!/^[1-9][0-9]*-[1-9][0-9]*$/.test(runKey)) {
        return { removed, residue: ["image-list:runKey tidak valid"] };
      }
      const listed = runner.run("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], {
        timeoutMs: 30_000,
      });
      if (listed.status !== 0) {
        return {
          removed,
          residue: [`image-list:${(listed.stderr || listed.stdout || "gagal").trim().slice(-500)}`],
        };
      }
      const tagPrefix = `${runKey}-`;
      for (const reference of listed.stdout
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean)) {
        const separator = reference.lastIndexOf(":");
        if (separator <= 0) continue;
        const repository = reference.slice(0, separator);
        const tag = reference.slice(separator + 1);
        if (!/^gemastik-ci-[A-Za-z0-9_.-]+$/.test(repository)) continue;
        if (!tag.startsWith(tagPrefix)) continue;
        const sha = tag.slice(tagPrefix.length);
        if (!/^[0-9a-f]{40}$/.test(sha)) continue;
        const result = runner.run("docker", ["image", "rm", "-f", reference], {
          timeoutMs: 120_000,
        });
        if (result.status === 0) {
          removed.push(reference);
        } else {
          residue.push(
            `image:${reference}:${(result.stderr || result.stdout || "gagal").trim().slice(-500)}`,
          );
        }
      }
      return { removed, residue };
    },
    removeBuilder: (name) => run(["buildx", "rm", name]),
    removeImage: (reference) => run(["image", "rm", "-f", reference]),
    removeNetwork: (name) => run(["network", "rm", name]),
    removeVolume: (name) => run(["volume", "rm", "-f", name]),
    removeJitRunner: options.removeJitRunner ?? (() => false),
    removeVm: options.removeVm ?? (() => false),
    killProcess: (pid, runKey) => {
      if (process.platform === "linux") {
        try {
          const cmdline = readFileSync(`/proc/${String(pid)}/cmdline`, "utf8");
          if (!cmdline.includes(runKey)) return false;
          process.kill(pid, "SIGTERM");
          return true;
        } catch {
          return false;
        }
      }
      return false;
    },
    resourceExists: (kind, id, metadata) => {
      if (kind === "vm" || kind === "jitRunner") {
        const custom = options.resourceExists?.(kind, id, metadata);
        if (custom !== undefined) return custom;
      }
      if (kind === "composeProject") {
        const containers = runner.run(
          "docker",
          [
            "ps",
            "-aq",
            "--filter",
            `label=com.docker.compose.project=${id}`,
            "--format",
            "{{.ID}}",
          ],
          { timeoutMs: 30_000 },
        );
        if (containers.status === 0 && containers.stdout.trim().length > 0) return true;
        return inspect(["network", "inspect", id]);
      }
      if (kind === "container") return inspect(["container", "inspect", id]);
      if (kind === "builder") return inspect(["buildx", "inspect", id]);
      if (kind === "image") return inspect(["image", "inspect", id]);
      if (kind === "network") return inspect(["network", "inspect", id]);
      if (kind === "volume") return inspect(["volume", "inspect", id]);
      return false;
    },
    listRunResources: (runKey) => {
      const resources: Array<{ kind: ResourceKind; id: string }> = [];
      const containers = runner.run(
        "docker",
        [
          "ps",
          "-a",
          "--filter",
          `label=gemastik.ephemeral.run=${runKey}`,
          "--format",
          "{{.Names}}",
        ],
        { timeoutMs: 30_000 },
      );
      if (containers.status === 0) {
        for (const name of containers.stdout.split(/\r?\n/).filter(Boolean)) {
          resources.push({ kind: "container", id: name });
        }
      }
      return resources;
    },
  };
}

export function makeSigningKey(options: {
  key?: string | undefined;
  file?: string | undefined;
}): string {
  if (options.key) return options.key;
  if (options.file) {
    if (!existsSync(options.file))
      throw new RuntimeError(`Berkas kunci tidak ditemukan: ${options.file}`);
    const key = readFileSync(options.file, "utf8").trim();
    if (!key) throw new RuntimeError("Berkas kunci penandatangan kosong");
    return key;
  }
  throw new RuntimeError("Kunci penandatangan bukti cleanup wajib diisi");
}
