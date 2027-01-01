import { existsSync, readdirSync } from "node:fs";
import { acquireHostLock, heartbeatHostLock, releaseHostLock, runLockFile } from "./runtime.ts";
import type { HostLockHandle } from "./runtime.ts";
import {
  atomicWriteJson,
  ensureDir,
  isRecord,
  isUnknownArray,
  readJsonFile,
  safeJoin,
  withFileLock,
} from "./util.ts";
import { BrokerError } from "./broker-request.ts";
import type { BrokerRequest } from "./broker-request.ts";

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const STATUSES = new Set(["provisioned", "launched", "evidence-ready", "cleaned", "failed"]);

export type BrokerRunStatus = "provisioned" | "launched" | "evidence-ready" | "cleaned" | "failed";

export interface BrokerLeaseRecord {
  owner: string;
  pid: number;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
}

export interface BrokerResource {
  kind: string;
  id: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface BrokerReceiverVmState {
  vmName: string;
  vmId: string;
  nonce: string;
  runnerLabel: string;
}

export interface BrokerGpuRuntimeState {
  runtimeName: string;
  nonce: string;
}

export interface BrokerRunState {
  schemaVersion: 1;
  bindingDigest: string;
  repository: string;
  repositoryId: number;
  runId: string;
  runAttempt: string;
  runKey: string;
  stagingJobId: number;
  runnerId: number;
  runnerLabel: string;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
  status: BrokerRunStatus;
  lease: BrokerLeaseRecord;
  createdAt: string;
  updatedAt: string;
  receiverVm: BrokerReceiverVmState | null;
  gpuRuntime: BrokerGpuRuntimeState | null;
  supervisorHandle: string | null;
  resources: BrokerResource[];
  cleanupAttempts: number;
  lastCleanupAt: string | null;
  lastCleanupJobId: number | null;
  assignmentDigest: string | null;
  stagingEvidenceDigest: string | null;
  jitConfigDigest: string | null;
  lastError: string | null;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function requireRunKey(runKey: string): string {
  if (!RUN_KEY_PATTERN.test(runKey)) fail("runKey broker tidak valid");
  return runKey;
}

export function brokerOwner(runKey: string): string {
  return `broker:${requireRunKey(runKey)}`;
}

export function brokerRunDir(stateRoot: string, runKey: string): string {
  return safeJoin(stateRoot, "broker", "runs", requireRunKey(runKey));
}

export function brokerStateFile(stateRoot: string, runKey: string): string {
  return safeJoin(brokerRunDir(stateRoot, runKey), "state.json");
}

export function brokerCleanupEvidenceFile(stateRoot: string, runKey: string): string {
  return safeJoin(brokerRunDir(stateRoot, runKey), "cleanup-evidence.json");
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isBrokerRunStatus(value: unknown): value is BrokerRunStatus {
  return typeof value === "string" && STATUSES.has(value);
}

function requireStateString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value) fail(`Field ${key} state broker tidak valid`);
  return value;
}

function requireStateDate(record: Record<string, unknown>, key: string): string {
  const value = requireStateString(record, key);
  if (Number.isNaN(Date.parse(value))) fail(`Waktu ${key} state broker tidak valid`);
  return value;
}

function validateResource(value: unknown): BrokerResource {
  if (!isRecord(value)) fail("Resource broker tidak valid");
  if (typeof value["kind"] !== "string" || !value["kind"])
    fail("Jenis resource broker tidak valid");
  if (typeof value["id"] !== "string" || !value["id"]) fail("ID resource broker tidak valid");
  if (typeof value["createdAt"] !== "string" || Number.isNaN(Date.parse(value["createdAt"]))) {
    fail("Waktu resource broker tidak valid");
  }
  if (
    value["metadata"] !== null &&
    value["metadata"] !== undefined &&
    !isRecord(value["metadata"])
  ) {
    fail("Metadata resource broker tidak valid");
  }
  return {
    kind: value["kind"],
    id: value["id"],
    metadata: value["metadata"] === undefined ? null : value["metadata"],
    createdAt: value["createdAt"],
  };
}

export function validateBrokerRunState(input: unknown): BrokerRunState {
  if (!isRecord(input)) fail("Rekaman state broker tidak valid");
  if (input["schemaVersion"] !== 1) fail("Versi state broker tidak didukung");
  if (
    typeof input["bindingDigest"] !== "string" ||
    !HEX_DIGEST_PATTERN.test(input["bindingDigest"])
  ) {
    fail("Digest identitas state broker tidak valid");
  }
  const bindingDigest = requireStateString(input, "bindingDigest");
  const repository = requireStateString(input, "repository");
  const runId = requireStateString(input, "runId");
  const runAttempt = requireStateString(input, "runAttempt");
  const runKey = requireStateString(input, "runKey");
  const runnerLabel = requireStateString(input, "runnerLabel");
  const candidateSha = requireStateString(input, "candidateSha");
  const expectedMainSha = requireStateString(input, "expectedMainSha");
  const correlationId = requireStateString(input, "correlationId");
  const createdAt = requireStateDate(input, "createdAt");
  const updatedAt = requireStateDate(input, "updatedAt");
  if (!isPositiveInteger(input["repositoryId"])) fail("repositoryId state broker tidak valid");
  if (!isPositiveInteger(input["stagingJobId"])) fail("stagingJobId state broker tidak valid");
  if (!isPositiveInteger(input["runnerId"])) fail("runnerId state broker tidak valid");
  if (input["mode"] !== "warm" && input["mode"] !== "cold") fail("mode state broker tidak valid");
  const mode = input["mode"];
  if (typeof input["promotionEnabled"] !== "boolean") {
    fail("promotionEnabled state broker tidak valid");
  }
  const promotionEnabled = input["promotionEnabled"];
  if (!isBrokerRunStatus(input["status"])) {
    fail("status state broker tidak valid");
  }
  const status = input["status"];
  const leaseRaw = input["lease"];
  if (!isRecord(leaseRaw)) fail("Lease state broker tidak valid");
  const lease = {
    owner: requireStateString(leaseRaw, "owner"),
    pid: leaseRaw["pid"],
    acquiredAt: requireStateDate(leaseRaw, "acquiredAt"),
    heartbeatAt: requireStateDate(leaseRaw, "heartbeatAt"),
    expiresAt: requireStateDate(leaseRaw, "expiresAt"),
  };
  if (typeof lease.pid !== "number" || !Number.isInteger(lease.pid)) {
    fail("PID lease state broker tidak valid");
  }
  let receiverVm: BrokerReceiverVmState | null = null;
  if (input["receiverVm"] !== null) {
    const raw = input["receiverVm"];
    if (!isRecord(raw)) fail("receiverVm state broker tidak valid");
    if (
      typeof raw["vmName"] !== "string" ||
      typeof raw["vmId"] !== "string" ||
      typeof raw["nonce"] !== "string" ||
      typeof raw["runnerLabel"] !== "string"
    ) {
      fail("receiverVm state broker tidak lengkap");
    }
    receiverVm = {
      vmName: raw["vmName"],
      vmId: raw["vmId"],
      nonce: raw["nonce"],
      runnerLabel: raw["runnerLabel"],
    };
  }
  let gpuRuntime: BrokerGpuRuntimeState | null = null;
  if (input["gpuRuntime"] !== null) {
    const raw = input["gpuRuntime"];
    if (!isRecord(raw)) fail("gpuRuntime state broker tidak valid");
    if (typeof raw["runtimeName"] !== "string" || typeof raw["nonce"] !== "string") {
      fail("gpuRuntime state broker tidak lengkap");
    }
    gpuRuntime = { runtimeName: raw["runtimeName"], nonce: raw["nonce"] };
  }
  if (!isStringOrNull(input["supervisorHandle"])) fail("supervisorHandle state broker tidak valid");
  if (!isUnknownArray(input["resources"])) fail("resources state broker tidak valid");
  const resources = input["resources"].map(validateResource);
  if (
    typeof input["cleanupAttempts"] !== "number" ||
    !Number.isInteger(input["cleanupAttempts"]) ||
    input["cleanupAttempts"] < 0
  ) {
    fail("cleanupAttempts state broker tidak valid");
  }
  if (!isStringOrNull(input["lastCleanupAt"])) fail("lastCleanupAt state broker tidak valid");
  if (!isStringOrNull(input["assignmentDigest"])) {
    fail("assignmentDigest state broker tidak valid");
  }
  if (!isStringOrNull(input["stagingEvidenceDigest"])) {
    fail("stagingEvidenceDigest state broker tidak valid");
  }
  if (!isStringOrNull(input["jitConfigDigest"])) fail("jitConfigDigest state broker tidak valid");
  if (!isStringOrNull(input["lastError"])) fail("lastError state broker tidak valid");
  if (input["lastCleanupJobId"] !== null && !isPositiveInteger(input["lastCleanupJobId"])) {
    fail("lastCleanupJobId state broker tidak valid");
  }
  return {
    schemaVersion: 1,
    bindingDigest,
    repository,
    repositoryId: input["repositoryId"],
    runId,
    runAttempt,
    runKey,
    stagingJobId: input["stagingJobId"],
    runnerId: input["runnerId"],
    runnerLabel,
    candidateSha,
    expectedMainSha,
    correlationId,
    mode,
    promotionEnabled,
    status,
    lease: {
      owner: lease.owner,
      pid: lease.pid,
      acquiredAt: lease.acquiredAt,
      heartbeatAt: lease.heartbeatAt,
      expiresAt: lease.expiresAt,
    },
    createdAt,
    updatedAt,
    receiverVm,
    gpuRuntime,
    supervisorHandle: input["supervisorHandle"],
    resources,
    cleanupAttempts: input["cleanupAttempts"],
    lastCleanupAt: input["lastCleanupAt"],
    lastCleanupJobId: input["lastCleanupJobId"],
    assignmentDigest: input["assignmentDigest"],
    stagingEvidenceDigest: input["stagingEvidenceDigest"],
    jitConfigDigest: input["jitConfigDigest"],
    lastError: input["lastError"],
  };
}

export class BrokerStateStore {
  private readonly stateRoot: string;
  private readonly now: () => Date;

  constructor(stateRoot: string, now: () => Date = () => new Date()) {
    this.stateRoot = stateRoot;
    this.now = now;
  }

  read(runKey: string): BrokerRunState | null {
    const file = brokerStateFile(this.stateRoot, runKey);
    if (!existsSync(file)) return null;
    let raw: unknown;
    try {
      raw = readJsonFile(file);
    } catch (error) {
      fail(
        `State broker rusak untuk ${runKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (isRecord(raw) && raw["runKey"] !== runKey) {
      fail("runKey state broker tidak cocok dengan direktori");
    }
    return validateBrokerRunState(raw);
  }

  listRunKeys(): string[] {
    const base = safeJoin(this.stateRoot, "broker", "runs");
    if (!existsSync(base)) return [];
    return readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && RUN_KEY_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  listStates(): BrokerRunState[] {
    const states: BrokerRunState[] = [];
    for (const runKey of this.listRunKeys()) {
      const state = this.read(runKey);
      if (state) states.push(state);
    }
    return states;
  }

  create(state: BrokerRunState): BrokerRunState {
    requireRunKey(state.runKey);
    const file = brokerStateFile(this.stateRoot, state.runKey);
    const lockFile = `${file}.lock`;
    ensureDir(brokerRunDir(this.stateRoot, state.runKey));
    return withFileLock(
      lockFile,
      () => {
        if (existsSync(file)) fail(`State broker sudah ada untuk ${state.runKey}`);
        const timestamp = this.now().toISOString();
        const next: BrokerRunState = {
          ...state,
          createdAt: state.createdAt || timestamp,
          updatedAt: timestamp,
        };
        atomicWriteJson(file, next, 0o600);
        return next;
      },
      { now: () => this.now().getTime() },
    );
  }

  update(runKey: string, mutate: (current: BrokerRunState) => BrokerRunState): BrokerRunState {
    requireRunKey(runKey);
    const file = brokerStateFile(this.stateRoot, runKey);
    const lockFile = `${file}.lock`;
    ensureDir(brokerRunDir(this.stateRoot, runKey));
    return withFileLock(
      lockFile,
      () => {
        if (!existsSync(file)) fail(`State broker tidak ditemukan untuk ${runKey}`);
        const current = this.read(runKey);
        if (!current) fail(`State broker tidak ditemukan untuk ${runKey}`);
        const timestamp = this.now().toISOString();
        const next: BrokerRunState = {
          ...mutate(current),
          updatedAt: timestamp,
        };
        atomicWriteJson(file, next, 0o600);
        return next;
      },
      { now: () => this.now().getTime() },
    );
  }
}

export function leaseIsActive(state: BrokerRunState, now: Date): boolean {
  const expires = Date.parse(state.lease.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}

function heartbeatLeaseRecord(
  lease: BrokerLeaseRecord,
  now: Date,
  ttlMs: number,
): BrokerLeaseRecord {
  const timestamp = now.toISOString();
  return {
    ...lease,
    heartbeatAt: timestamp,
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
  };
}

export function refreshedLease(state: BrokerRunState, now: Date, ttlMs: number): BrokerLeaseRecord {
  return heartbeatLeaseRecord(state.lease, now, ttlMs);
}

export function createBrokerState(
  request: BrokerRequest,
  bindingDigest: string,
  now: Date,
  leaseTtlMs: number,
): BrokerRunState {
  const owner = brokerOwner(request.runKey);
  const timestamp = now.toISOString();
  const stagingJobId = request.action === "finalize" ? request.stagingJobId : request.jobId;
  return {
    schemaVersion: 1,
    bindingDigest,
    repository: request.repository,
    repositoryId: request.repositoryId,
    runId: String(request.runId),
    runAttempt: String(request.runAttempt),
    runKey: request.runKey,
    stagingJobId,
    runnerId: request.runnerId,
    runnerLabel: request.runnerLabel,
    candidateSha: request.candidateSha,
    expectedMainSha: request.expectedMainSha,
    correlationId: request.correlationId,
    mode: request.mode,
    promotionEnabled: request.promotionEnabled,
    status: "provisioned",
    lease: {
      owner,
      pid: process.pid,
      acquiredAt: timestamp,
      heartbeatAt: timestamp,
      expiresAt: new Date(now.getTime() + leaseTtlMs).toISOString(),
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    receiverVm: null,
    gpuRuntime: null,
    supervisorHandle: null,
    resources: [],
    cleanupAttempts: 0,
    lastCleanupAt: null,
    lastCleanupJobId: null,
    assignmentDigest: null,
    stagingEvidenceDigest: null,
    jitConfigDigest: null,
    lastError: null,
  };
}

export function requireActiveBrokerLease(state: BrokerRunState, now: Date, label: string): void {
  if (state.status === "cleaned" || state.status === "failed") {
    fail(`${label} ditolak karena status run sudah ${state.status}`);
  }
  if (!leaseIsActive(state, now)) {
    fail(`${label} ditolak karena lease broker sudah kedaluwarsa`);
  }
}

interface HostLockSnapshot {
  runKey: string;
  owner: string;
  expiresAt: string;
}

function readHostLockSnapshot(stateRoot: string): HostLockSnapshot | null {
  const lockFile = runLockFile(stateRoot);
  if (!existsSync(lockFile)) return null;
  let raw: unknown;
  try {
    raw = readJsonFile(lockFile);
  } catch {
    return { runKey: "", owner: "", expiresAt: "" };
  }
  if (!isRecord(raw)) return { runKey: "", owner: "", expiresAt: "" };
  return {
    runKey: typeof raw["runKey"] === "string" ? raw["runKey"] : "",
    owner: typeof raw["owner"] === "string" ? raw["owner"] : "",
    expiresAt: typeof raw["expiresAt"] === "string" ? raw["expiresAt"] : "",
  };
}

function hostLockIsCurrent(snapshot: HostLockSnapshot, now: Date): boolean {
  const expires = Date.parse(snapshot.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}

export function assertBrokerHostLockHeld(
  stateRoot: string,
  runKey: string,
  ttlMs: number,
  now: Date,
  nowFn: () => Date = () => now,
): HostLockHandle {
  const owner = brokerOwner(runKey);
  const snapshot = readHostLockSnapshot(stateRoot);
  if (!snapshot) fail("Kunci host broker tidak ditemukan");
  if (snapshot.runKey !== runKey || snapshot.owner !== owner) {
    fail("Kunci host broker dimiliki run lain");
  }
  if (!hostLockIsCurrent(snapshot, now)) fail("Kunci host broker sudah kedaluwarsa");
  const handle: HostLockHandle = {
    lockFile: runLockFile(stateRoot),
    runKey,
    owner,
    expiresAt: now.getTime() + ttlMs,
  };
  heartbeatHostLock(handle, ttlMs, nowFn);
  return handle;
}

export function acquireBrokerHostLock(
  stateRoot: string,
  runKey: string,
  ttlMs: number,
  now: Date,
): HostLockHandle {
  const snapshot = readHostLockSnapshot(stateRoot);
  if (snapshot && hostLockIsCurrent(snapshot, now)) {
    fail("Kunci host broker masih dipegang proses lain");
  }
  return acquireHostLock({
    stateRoot,
    runKey,
    owner: brokerOwner(runKey),
    ttlMs,
    now: () => now,
  });
}

export function acquireOrResumeBrokerHostLock(
  stateRoot: string,
  runKey: string,
  ttlMs: number,
  now: Date,
  nowFn: () => Date = () => now,
  allowDuringMaintenance = false,
): HostLockHandle {
  const owner = brokerOwner(runKey);
  const snapshot = readHostLockSnapshot(stateRoot);
  if (snapshot && snapshot.runKey === runKey && snapshot.owner === owner) {
    const handle: HostLockHandle = {
      lockFile: runLockFile(stateRoot),
      runKey,
      owner,
      expiresAt: now.getTime() + ttlMs,
    };
    heartbeatHostLock(handle, ttlMs, nowFn);
    return handle;
  }
  if (snapshot && hostLockIsCurrent(snapshot, now)) {
    fail("Kunci host broker dipegang run lain yang masih aktif");
  }
  return acquireHostLock({
    stateRoot,
    runKey,
    owner,
    ttlMs,
    now: () => now,
    allowDuringMaintenance,
  });
}

export function releaseBrokerHostLock(stateRoot: string, runKey: string): void {
  const handle: HostLockHandle = {
    lockFile: runLockFile(stateRoot),
    runKey,
    owner: brokerOwner(runKey),
    expiresAt: 0,
  };
  releaseHostLock(handle);
}

export function addBrokerResource(
  resources: BrokerResource[],
  resource: Omit<BrokerResource, "createdAt" | "metadata"> & {
    metadata?: Record<string, unknown> | null;
    createdAt?: string;
  },
  now: Date,
): BrokerResource[] {
  const existingIndex = resources.findIndex(
    (entry) => entry.kind === resource.kind && entry.id === resource.id,
  );
  const normalized: BrokerResource = {
    kind: resource.kind,
    id: resource.id,
    metadata: resource.metadata ?? null,
    createdAt: resource.createdAt ?? now.toISOString(),
  };
  if (existingIndex < 0) return [...resources, normalized];
  return resources.map((entry, index) => (index === existingIndex ? normalized : entry));
}
