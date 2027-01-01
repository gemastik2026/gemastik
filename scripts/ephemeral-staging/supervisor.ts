import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  CacheError,
  ensureCacheCapacity,
  modelCacheSpecifications,
  publishBuildCache,
  verifyCacheEntry,
  cacheEntryPath,
} from "./cache.ts";
import type {
  BuildCheckResult,
  CacheManifest,
  DiskSpaceProbe,
  EnsureCacheCapacityResult,
} from "./cache.ts";
import {
  RuntimeError,
  RuntimeIsolationError,
  cancelRunLease,
  createDockerCleanupAdapter,
  createDockerRuntimeBackend,
  createPreparedRun,
  defaultCommandRunner,
  finalizeRun,
  finishRun,
  getHostQuarantine,
  loadRunInventory,
  makeSigningKey,
  preparationOnlyBackend,
  provisionPreparedRun,
  registerResource,
  runWatchdog,
  startRun,
  validateGitSha,
  validateRunIdentity,
  verifyCleanupEvidenceFile,
  verifyPromotionGate,
} from "./runtime.ts";
import type {
  CleanupAdapter,
  CleanupEvidence,
  CleanupResult,
  CommandRunner,
  FinishRunOptions,
  HostLockHandle,
  RuntimeBackend,
  StartRunOptions,
  StartedRun,
  WatchdogReport,
} from "./runtime.ts";
import {
  expectationFromProvisioning,
  fetchRunnerAssignment,
  validateAssignmentExpectation,
  writeRunnerAssignmentEvidence,
  writeRunnerProvisioningRecord,
} from "./assignment.ts";
import type {
  AssignmentExpectation,
  RunnerAssignmentResult,
  RunnerProvisioningPayload,
  VerifiedRunnerAssignment,
} from "./assignment.ts";
import {
  createIsolationProof,
  createJitReceiverVm,
  validateIsolationPair,
  validateJitIsolationProof,
  verifyObservedReceiverVm,
} from "./isolation.ts";
import type {
  GpuRuntimeSpec,
  JitReceiverVmSpec,
  ReceiverVmHandle,
  RunnerVmController,
} from "./isolation.ts";
import {
  atomicWriteFile,
  canonicalJson,
  ensureDir,
  isRecord,
  isUnknownArray,
  readJsonFile,
  safeJoin,
} from "./util.ts";

export interface SupervisorHostConfig {
  stateRoot: string;
  workRoot: string;
  repoRoot?: string | undefined;
  cacheRoot?: string | undefined;
  modelStorageRoot?: string | undefined;
  signingKey: string;
  runner?: CommandRunner | undefined;
  cleanupAdapter?: CleanupAdapter | undefined;
  backend?: RuntimeBackend | undefined;
  now?: (() => Date) | undefined;
}

function requireSigningKey(options: SupervisorHostConfig): string {
  if (!options.signingKey) throw new RuntimeError("Kunci penandatangan supervisor wajib diisi");
  return options.signingKey;
}

export interface SupervisorPreflightOptions {
  cacheRoot: string;
  modelStorageRoot?: string | undefined;
  modelsLockPath?: string | undefined;
  rerankerManifest?: unknown;
  requireRerankerManifest?: boolean | undefined;
  requireModelCache?: boolean | undefined;
  reservedTempBytes?: number | undefined;
  activeRuns?: string[] | undefined;
  protectedTags?: string[] | undefined;
  mode?: "warm" | "cold" | undefined;
  stateRoot?: string | undefined;
  probe?: DiskSpaceProbe | undefined;
}

export interface SupervisorPreflightResult {
  ok: boolean;
  errors: string[];
  capacity?: EnsureCacheCapacityResult | undefined;
  models: {
    ok: boolean;
    checked: number;
    missing: string[];
    errors: string[];
  };
  hostQuarantine: ReturnType<typeof getHostQuarantine>;
}

export function verifyModelCache(
  cacheRoot: string,
  options: {
    lockPath: string;
    rerankerManifest?: unknown;
    requireRerankerManifest?: boolean | undefined;
    requireEntries?: boolean | undefined;
  },
): {
  ok: boolean;
  checked: number;
  missing: string[];
  errors: string[];
} {
  const specsResult = modelCacheSpecifications(options.lockPath, {
    rerankerManifest: options.rerankerManifest,
    requireRerankerManifest: options.requireRerankerManifest,
  });
  const errors = [...specsResult.errors];
  const missing: string[] = [];
  let checked = 0;
  for (const spec of specsResult.specs) {
    checked += 1;
    const entryDir = cacheEntryPath(cacheRoot, "models", spec.key);
    if (!existsSync(entryDir)) {
      missing.push(spec.key);
      if (options.requireEntries) errors.push(`Artefak model belum ada di cache: ${spec.key}`);
      continue;
    }
    const verified = verifyCacheEntry(entryDir, spec.key);
    if (!verified.ok || !verified.manifest) {
      errors.push(`Cache model rusak untuk ${spec.key}: ${verified.errors.join("; ")}`);
      continue;
    }
    const expected = spec.expectedFiles;
    if (expected) {
      const manifestFiles = new Map(verified.manifest.files.map((file) => [file.path, file]));
      if (manifestFiles.size !== expected.length) {
        errors.push(`Jumlah berkas cache model tidak cocok untuk ${spec.key}`);
      }
      for (const file of expected) {
        const actual = manifestFiles.get(file.path);
        if (!actual || actual.sizeBytes !== file.sizeBytes || actual.sha256 !== file.sha256) {
          errors.push(`Berkas cache model tidak cocok untuk ${spec.key}: ${file.path}`);
        }
      }
    }
    const expectedDigest = spec.source?.digest;
    const expectedRevision = spec.source?.revision;
    if (expectedDigest && verified.manifest.source.digest !== expectedDigest) {
      errors.push(`Digest sumber cache model tidak cocok untuk ${spec.key}`);
    }
    if (expectedRevision && verified.manifest.source.revision !== expectedRevision) {
      errors.push(`Revisi sumber cache model tidak cocok untuk ${spec.key}`);
    }
    const expectedMetadata = spec.expectedMetadata;
    if (expectedMetadata) {
      const metadata = verified.manifest.source.metadata;
      if (!isRecord(metadata)) {
        errors.push(`Metadata sumber cache model hilang untuk ${spec.key}`);
      } else {
        for (const [key, value] of Object.entries(expectedMetadata)) {
          if (canonicalJson(metadata[key]) !== canonicalJson(value)) {
            errors.push(`Metadata sumber cache model tidak cocok (${key}) untuk ${spec.key}`);
          }
        }
      }
    }
  }
  return { ok: errors.length === 0, checked, missing, errors };
}

export function supervisorPreflight(
  options: SupervisorPreflightOptions,
): SupervisorPreflightResult {
  const errors: string[] = [];
  const hostQuarantine = options.stateRoot ? getHostQuarantine(options.stateRoot) : null;
  if (hostQuarantine) {
    errors.push(`Host dikarantina: ${hostQuarantine.reason}`);
  }
  let capacity: EnsureCacheCapacityResult | undefined;
  if (options.mode !== "cold") {
    capacity = ensureCacheCapacity({
      cacheRoot: options.cacheRoot,
      modelStorageRoot: options.modelStorageRoot,
      reservedTempBytes: options.reservedTempBytes,
      activeRuns: options.activeRuns,
      protectedTags: options.protectedTags,
      mode: options.mode,
      probe: options.probe,
    });
    if (!capacity.ok) errors.push(capacity.reason ?? "Kapasitas cache tidak mencukupi");
  }
  let models: {
    ok: boolean;
    checked: number;
    missing: string[];
    errors: string[];
  } = { ok: true, checked: 0, missing: [], errors: [] };
  if (options.modelsLockPath) {
    models = verifyModelCache(options.cacheRoot, {
      lockPath: options.modelsLockPath,
      rerankerManifest: options.rerankerManifest,
      requireRerankerManifest: options.requireRerankerManifest,
      requireEntries: options.requireModelCache,
    });
    if (!models.ok) errors.push(...models.errors);
  }
  return {
    ok: errors.length === 0,
    errors,
    capacity,
    models,
    hostQuarantine,
  };
}

export function startSupervisedRun(options: SupervisorHostConfig & StartRunOptions): StartedRun {
  requireSigningKey(options);
  return startRun({
    ...options,
    backend:
      options.backend ??
      (process.env["EPHEMERAL_STAGING_PREPARE_ONLY"] === "1"
        ? preparationOnlyBackend
        : createDockerRuntimeBackend()),
    runner: options.runner ?? defaultCommandRunner,
  });
}

export interface SupervisedJobOutcome {
  checks: BuildCheckResult[];
  error?: string | undefined;
}

export interface RunSupervisedJobOptions extends SupervisorHostConfig, StartRunOptions {
  execute: (started: StartedRun) => SupervisedJobOutcome;
  publishBuildCache?: boolean | undefined;
  buildMetadataPath?: string | undefined;
  expectedBuild?:
    | {
        targetId: string;
        platform: string;
        imageDigest: string;
      }
    | undefined;
  protectedPaths?: string[] | undefined;
  skipStart?: boolean | undefined;
}

export interface SupervisedJobResult {
  started?: StartedRun | undefined;
  checks: BuildCheckResult[];
  jobError?: string | undefined;
  evidence: CleanupEvidence;
  evidenceFile: string;
  cleanup: CleanupResult;
  publishedCacheKeys: string[];
  promotionAllowed: boolean;
}

export function runSupervisedJob(options: RunSupervisedJobOptions): SupervisedJobResult {
  requireSigningKey(options);
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  const adapter =
    options.cleanupAdapter ??
    createDockerCleanupAdapter({ runner: options.runner ?? defaultCommandRunner });
  let started: StartedRun | undefined;
  let checks: BuildCheckResult[] = [];
  let jobError: string | undefined;
  try {
    started = startSupervisedRun(options);
    const outcome = options.execute(started);
    checks = outcome.checks;
    jobError = outcome.error;
  } catch (error) {
    jobError = error instanceof Error ? error.message : String(error);
    checks = [{ name: "provision-or-execute", result: "failure" }];
  }
  const runKey = identity.runKey;
  const existingInventory = loadRunInventory(options.stateRoot, runKey);
  if (!started && !existingInventory) {
    throw new RuntimeError(
      `Run tidak dapat dimulai dan tidak ada resource yang perlu dibersihkan: ${jobError ?? "alasan tidak diketahui"}`,
    );
  }
  const checksPassed =
    jobError === undefined &&
    checks.length > 0 &&
    checks.every((item) => item.result === "success");
  let finish: ReturnType<typeof finishRun> | ReturnType<typeof finalizeRun>;
  try {
    const finishOptions: FinishRunOptions = {
      stateRoot: options.stateRoot,
      runKey,
      signingKey: options.signingKey,
      adapter,
      protectedPaths: options.protectedPaths,
      now: options.now,
      ...(started ? { hostLock: started.hostLock } : {}),
      checksPassed,
      checks,
      ...(options.publishBuildCache ? { publishBuildCache: true } : {}),
      ...(options.buildMetadataPath ? { buildMetadataPath: options.buildMetadataPath } : {}),
      ...(options.expectedBuild ? { expectedBuild: options.expectedBuild } : {}),
      ...(options.cacheRoot ? { cacheRoot: options.cacheRoot } : {}),
    };
    finish = finishRun(finishOptions);
  } catch (error) {
    const fallback = finalizeRun({
      stateRoot: options.stateRoot,
      runKey,
      signingKey: options.signingKey,
      adapter,
      protectedPaths: options.protectedPaths,
      now: options.now,
      ...(started ? { hostLock: started.hostLock } : {}),
    });
    finish = {
      ...fallback,
      publishedCacheKeys: [],
    };
    if (jobError === undefined) {
      jobError = error instanceof Error ? error.message : String(error);
    }
  }
  const publishedCacheKeys = "publishedCacheKeys" in finish ? finish.publishedCacheKeys : [];
  const promotionAllowed =
    jobError === undefined &&
    checks.length > 0 &&
    checks.every((check) => check.result === "success") &&
    finish.cleanup.ok;
  return {
    ...(started ? { started } : {}),
    checks,
    ...(jobError ? { jobError } : {}),
    evidence: finish.evidence,
    evidenceFile: finish.evidenceFile,
    cleanup: finish.cleanup,
    publishedCacheKeys,
    promotionAllowed,
  };
}

export interface WaitForRunnerAssignmentOptions {
  expected: AssignmentExpectation;
  provisioning: RunnerProvisioningPayload;
  token: string;
  apiUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  requestTimeoutMs?: number | undefined;
  sleep?: ((milliseconds: number) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
  signal?: AbortSignal | undefined;
}

export async function waitForRunnerAssignment(
  options: WaitForRunnerAssignmentOptions,
): Promise<RunnerAssignmentResult> {
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  const sleep =
    options.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
      }));
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return {
      ok: false,
      classification: "error",
      errors: ["Batas waktu verifikasi penugasan tidak valid"],
    };
  }
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    return {
      ok: false,
      classification: "error",
      errors: ["Interval polling penugasan tidak valid"],
    };
  }
  const started = now();
  let lastPendingErrors: string[] = [];
  for (;;) {
    if (options.signal?.aborted) {
      return { ok: false, classification: "error", errors: ["Verifikasi penugasan dibatalkan"] };
    }
    const elapsed = now() - started;
    const remaining = timeoutMs - elapsed;
    if (remaining <= 0) {
      return {
        ok: false,
        classification: "error",
        errors: ["Batas waktu verifikasi penugasan runner terlampaui", ...lastPendingErrors],
      };
    }
    const result = await fetchRunnerAssignment({
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      token: options.token,
      ...(options.apiUrl ? { apiUrl: options.apiUrl } : {}),
      repositoryFullName: options.expected.repositoryFullName,
      runId: options.expected.runId,
      runAttempt: options.expected.runAttempt,
      expected: options.expected,
      provisioning: options.provisioning,
      requestTimeoutMs: Math.max(1, Math.min(options.requestTimeoutMs ?? 10_000, remaining)),
      ...(options.signal ? { signal: options.signal } : {}),
      now: () => new Date(now()),
    });
    if (result.ok) return result;
    if (result.classification !== "pending") return result;
    lastPendingErrors = result.errors;
    const after = now() - started;
    if (after >= timeoutMs) {
      return {
        ok: false,
        classification: "error",
        errors: ["Batas waktu verifikasi penugasan runner terlampaui", ...lastPendingErrors],
      };
    }
    await sleep(Math.max(1, Math.min(pollIntervalMs, timeoutMs - after)));
  }
}

function createIsolatedCleanupAdapter(options: {
  base?: CleanupAdapter | undefined;
  controller: RunnerVmController;
  getHandle: () => ReceiverVmHandle | undefined;
}): CleanupAdapter {
  const failedVm = new Set<string>();
  const failedJit = new Set<string>();
  const base = options.base ?? {};
  const adapter: CleanupAdapter = { ...base };
  adapter.removeVm = (name) => {
    const handle = options.getHandle();
    if (handle && handle.vmName === name) {
      const result = options.controller.destroyReceiverVm(handle);
      if (!result.ok) failedVm.add(name);
      return result.ok;
    }
    const removed = base.removeVm?.(name) ?? false;
    if (!removed) failedVm.add(name);
    return removed;
  };
  adapter.removeJitRunner = (id) => {
    const runnerId = Number(id);
    if (options.controller.removeJitRegistration && Number.isInteger(runnerId)) {
      const result = options.controller.removeJitRegistration(runnerId);
      if (!result.ok) failedJit.add(id);
      return result.ok;
    }
    const removed = base.removeJitRunner?.(id) ?? false;
    if (!removed) failedJit.add(id);
    return removed;
  };
  adapter.resourceExists = (kind, id, metadata) => {
    if (kind === "vm") return failedVm.has(id);
    if (kind === "jitRunner") {
      return failedJit.has(id) || (base.resourceExists?.(kind, id, metadata) ?? false);
    }
    return base.resourceExists?.(kind, id, metadata) ?? false;
  };
  adapter.listRunResources = (runKey) => base.listRunResources?.(runKey) ?? [];
  return adapter;
}

export interface IsolatedRunnerJobOptions extends SupervisorHostConfig, StartRunOptions {
  receiverVm: JitReceiverVmSpec;
  gpuRuntime: GpuRuntimeSpec;
  controller: RunnerVmController;
  encodedJitConfig: string;
  expectedJobName: string;
  workflowPath: string;
  workflowName?: string | undefined;
  event: string;
  ref?: string | undefined;
  repositoryId: number;
  repositoryFullName: string;
  correlationId?: string | undefined;
  runnerId: number;
  runnerName: string;
  runnerLabel: string;
  labels: string[];
  assignment: {
    token: string;
    apiUrl?: string | undefined;
    fetchImpl?: typeof fetch | undefined;
    timeoutMs?: number | undefined;
    pollIntervalMs?: number | undefined;
    requestTimeoutMs?: number | undefined;
    sleep?: ((milliseconds: number) => Promise<void>) | undefined;
    now?: (() => number) | undefined;
    signal?: AbortSignal | undefined;
  };
  protectedPaths?: string[] | undefined;
  publishBuildCache?: boolean | undefined;
  buildMetadataPath?: string | undefined;
  expectedBuild?:
    | {
        targetId: string;
        platform: string;
        imageDigest: string;
      }
    | undefined;
  suite: (started: StartedRun, assignment: VerifiedRunnerAssignment) => SupervisedJobOutcome;
}

export interface IsolatedRunnerJobResult extends SupervisedJobResult {
  assignment?: VerifiedRunnerAssignment | undefined;
  assignmentEvidenceFile?: string | undefined;
  receiverVmDestroyed: boolean;
  gpuRuntimeProvisioned: boolean;
}

function normalizeDeviceSet(devices: string[]): string[] {
  return [...new Set(devices.map((device) => device.trim()).filter(Boolean))].sort();
}

export async function runIsolatedSupervisedJob(
  options: IsolatedRunnerJobOptions,
): Promise<IsolatedRunnerJobResult> {
  const signingKey = requireSigningKey(options);
  const now = options.now ?? (() => new Date());
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  const candidateSha = validateGitSha(
    typeof options.sha === "string" ? options.sha : "",
    "SHA kandidat",
  );
  if (!options.baseSha)
    throw new RuntimeError("SHA main (base-sha) wajib untuk verifikasi penugasan");
  const mainSha = validateGitSha(options.baseSha, "SHA main");
  const isolation = validateIsolationPair(options.receiverVm, options.gpuRuntime);
  if (!isolation.ok) throw new RuntimeIsolationError(isolation.errors.join("; "));
  if (
    options.receiverVm.runKey !== identity.runKey ||
    options.gpuRuntime.runKey !== identity.runKey
  ) {
    throw new RuntimeIsolationError("VM penerima JIT dan runtime GPU harus milik runKey ini");
  }
  if (options.receiverVm.runnerLabel !== options.runnerLabel) {
    throw new RuntimeIsolationError(
      "Label runner VM penerima tidak cocok dengan label yang didaftarkan",
    );
  }
  if (!options.labels.includes(options.runnerLabel)) {
    throw new RuntimeIsolationError("Daftar label runner tidak memuat label unik");
  }
  if (!options.gpu)
    throw new RuntimeIsolationError("Pemilihan GPU eksplisit wajib untuk runtime GPU");
  if (
    normalizeDeviceSet(options.gpu.requiredDeviceIds).join(",") !==
    normalizeDeviceSet(options.gpuRuntime.gpuDevices).join(",")
  ) {
    throw new RuntimeIsolationError("Pemetaan GPU runtime tidak cocok dengan spesifikasi GPU");
  }
  const expectation: AssignmentExpectation = {
    repositoryId: options.repositoryId,
    repositoryFullName: options.repositoryFullName,
    workflowPath: options.workflowPath,
    ...(options.workflowName ? { workflowName: options.workflowName } : {}),
    event: options.event,
    ref: options.ref ?? "refs/heads/main",
    mainSha,
    candidateSha,
    runId: identity.runId,
    runAttempt: identity.runAttempt,
    jobName: options.expectedJobName,
    runnerId: options.runnerId,
    runnerName: options.runnerName,
    runnerLabel: options.runnerLabel,
    labels: [...options.labels],
    ...(options.correlationId ? { correlationId: options.correlationId } : {}),
  };
  const expectationErrors = validateAssignmentExpectation(expectation);
  if (expectationErrors.length > 0) throw new RuntimeError(expectationErrors.join("; "));

  const prepared = createPreparedRun({
    ...options,
    sha: candidateSha,
    baseSha: mainSha,
    now,
  });
  let handle: ReceiverVmHandle | undefined;
  let observedReceiver: unknown;
  const cleanupAdapter = createIsolatedCleanupAdapter({
    ...(options.cleanupAdapter ? { base: options.cleanupAdapter } : {}),
    controller: options.controller,
    getHandle: () => handle,
  });
  let checks: BuildCheckResult[] = [];
  let jobError: string | undefined;
  let assignment: VerifiedRunnerAssignment | undefined;
  let assignmentEvidenceFile: string | undefined;
  let assignmentEvidenceVerified = false;
  let gpuRuntimeProvisioned = false;

  const failureEvidence = (reason: string): void => {
    try {
      const written = writeRunnerAssignmentEvidence({
        stateRoot: options.stateRoot,
        signingKey,
        payload: {
          schemaVersion: 1,
          runId: identity.runId,
          runAttempt: identity.runAttempt,
          runKey: identity.runKey,
          mainSha,
          candidateSha,
          repositoryId: options.repositoryId,
          repositoryFullName: options.repositoryFullName,
          workflowPath: options.workflowPath,
          event: expectation.event,
          ref: expectation.ref,
          jobName: options.expectedJobName,
          jobId: assignment?.jobId ?? 0,
          runnerId: options.runnerId,
          runnerName: options.runnerName,
          runnerLabel: options.runnerLabel,
          receiverVmName: options.receiverVm.vmName,
          receiverVmId: handle?.vmId ?? "belum-dibuat",
          gpuRuntimeName: options.gpuRuntime.runtimeName,
          assignmentDigest: assignment?.assignmentDigest ?? "0".repeat(64),
          ok: false,
          verifiedAt: now().toISOString(),
          error: reason,
        },
      });
      assignmentEvidenceFile = written.file;
      assignmentEvidenceVerified = false;
    } catch (error) {
      jobError = `${reason}; gagal menulis bukti penugasan: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  try {
    const created = createJitReceiverVm(
      options.controller,
      options.receiverVm,
      options.encodedJitConfig,
    );
    handle = created.handle;
    observedReceiver = created.observed;
    registerResource(
      prepared.inventoryFile,
      {
        kind: "vm",
        id: handle.vmName,
        metadata: {
          role: "jit-receiver-vm",
          vmId: handle.vmId,
          runnerLabel: handle.runnerLabel,
          nonce: handle.nonce,
        },
      },
      now,
    );
    registerResource(
      prepared.inventoryFile,
      {
        kind: "jitRunner",
        id: String(options.runnerId),
        metadata: {
          runnerId: options.runnerId,
          runnerName: options.runnerName,
          runnerLabel: options.runnerLabel,
        },
      },
      now,
    );
    const timeoutMs = options.assignment.timeoutMs ?? 5 * 60 * 1000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RuntimeError("Batas waktu verifikasi penugasan tidak valid");
    }
    const nowDate = now();
    const provisioning: RunnerProvisioningPayload = {
      ...expectation,
      schemaVersion: 1,
      runKey: identity.runKey,
      receiverVmName: handle.vmName,
      receiverVmId: handle.vmId,
      createdAt: nowDate.toISOString(),
      expiresAt: new Date(nowDate.getTime() + timeoutMs + 60_000).toISOString(),
    };
    const provisioningWritten = writeRunnerProvisioningRecord({
      stateRoot: options.stateRoot,
      record: provisioning,
      signingKey,
      now,
    });
    const proof = createIsolationProof(
      options.receiverVm,
      options.gpuRuntime,
      observedReceiver,
      true,
      now,
    );
    const proofCheck = validateJitIsolationProof(proof);
    if (!proofCheck.ok) throw new RuntimeIsolationError(proofCheck.errors.join("; "));

    const assignmentResult = await waitForRunnerAssignment({
      expected: expectationFromProvisioning(provisioningWritten.record),
      provisioning: provisioningWritten.record,
      token: options.assignment.token,
      ...(options.assignment.apiUrl ? { apiUrl: options.assignment.apiUrl } : {}),
      ...(options.assignment.fetchImpl ? { fetchImpl: options.assignment.fetchImpl } : {}),
      timeoutMs,
      ...(options.assignment.pollIntervalMs !== undefined
        ? { pollIntervalMs: options.assignment.pollIntervalMs }
        : {}),
      ...(options.assignment.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: options.assignment.requestTimeoutMs }
        : {}),
      ...(options.assignment.sleep ? { sleep: options.assignment.sleep } : {}),
      now: options.assignment.now ?? (() => now().getTime()),
      ...(options.assignment.signal ? { signal: options.assignment.signal } : {}),
    });
    if (!assignmentResult.ok || !assignmentResult.assignment) {
      throw new RuntimeIsolationError(
        `Verifikasi penugasan runner gagal: ${assignmentResult.errors.join("; ")}`,
      );
    }
    assignment = assignmentResult.assignment;
    const observedAgain = options.controller.observeReceiverVm(handle);
    const recheck = verifyObservedReceiverVm({
      handle,
      spec: options.receiverVm,
      observed: observedAgain,
    });
    if (!recheck.ok) throw new RuntimeIsolationError(recheck.errors.join("; "));
    if (options.assignment.signal?.aborted) {
      throw new RuntimeIsolationError("Run dibatalkan setelah verifikasi penugasan");
    }
    const evidenceWritten = writeRunnerAssignmentEvidence({
      stateRoot: options.stateRoot,
      signingKey,
      payload: {
        schemaVersion: 1,
        runId: identity.runId,
        runAttempt: identity.runAttempt,
        runKey: identity.runKey,
        mainSha,
        candidateSha,
        repositoryId: assignment.repositoryId,
        repositoryFullName: assignment.repositoryFullName,
        workflowPath: assignment.workflowPath,
        event: assignment.event,
        ref: assignment.ref,
        jobName: assignment.jobName,
        jobId: assignment.jobId,
        runnerId: assignment.runnerId,
        runnerName: assignment.runnerName,
        runnerLabel: assignment.runnerLabel,
        receiverVmName: handle.vmName,
        receiverVmId: handle.vmId,
        gpuRuntimeName: options.gpuRuntime.runtimeName,
        assignmentDigest: assignment.assignmentDigest,
        ok: true,
        verifiedAt: assignment.verifiedAt,
      },
    });
    assignmentEvidenceFile = evidenceWritten.file;
    assignmentEvidenceVerified = true;

    const provisioned = provisionPreparedRun(prepared, {
      stateRoot: options.stateRoot,
      backend: options.backend ?? createDockerRuntimeBackend({ deferComposeStart: true }),
      runner: options.runner ?? defaultCommandRunner,
      gpu: options.gpu,
      ...(options.verifyGpuAfterStart ? { verifyGpuAfterStart: options.verifyGpuAfterStart } : {}),
      repoRoot: options.repoRoot,
      now,
      releaseHostLockOnError: false,
    });
    gpuRuntimeProvisioned = true;
    if (options.assignment.signal?.aborted) {
      throw new RuntimeIsolationError("Run dibatalkan sebelum suite GPU dimulai");
    }
    const outcome = options.suite(provisioned, assignment);
    checks = outcome.checks;
    jobError = outcome.error;
    if (options.assignment.signal?.aborted) {
      throw new RuntimeIsolationError("Run dibatalkan setelah suite GPU dijalankan");
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    jobError = reason;
    try {
      cancelRunLease({ stateRoot: options.stateRoot, runKey: identity.runKey, now });
    } catch {}
    if (!assignmentEvidenceVerified) {
      failureEvidence(reason);
    }
    if (checks.length === 0 || checks.every((entry) => entry.result === "success")) {
      checks = [
        {
          name: assignmentEvidenceVerified ? "provision-or-execute" : "runner-assignment",
          result: "failure",
        },
      ];
    }
  }
  if (
    jobError !== undefined &&
    checks.length > 0 &&
    checks.every((entry) => entry.result === "success")
  ) {
    checks = [...checks, { name: "suite", result: "failure" }];
  }

  if (handle) {
    const vmName = handle.vmName;
    const inventory = loadRunInventory(options.stateRoot, identity.runKey);
    const vmRegistered = inventory?.resources.some(
      (resource) => resource.kind === "vm" && resource.id === vmName,
    );
    if (!vmRegistered) {
      const destroyed = options.controller.destroyReceiverVm(handle);
      if (!destroyed.ok) {
        jobError = `${jobError ?? "cleanup"}; VM penerima tidak wajib terdaftar dan gagal dimusnahkan: ${destroyed.errors.join("; ")}`;
      }
      if (options.controller.removeJitRegistration) {
        options.controller.removeJitRegistration(options.runnerId);
      }
    }
  }

  const checksPassed =
    jobError === undefined &&
    assignment !== undefined &&
    assignmentEvidenceVerified &&
    checks.length > 0 &&
    checks.every((item) => item.result === "success");
  let finish: ReturnType<typeof finishRun> | ReturnType<typeof finalizeRun>;
  try {
    const finishOptions: FinishRunOptions = {
      stateRoot: options.stateRoot,
      runKey: identity.runKey,
      signingKey,
      adapter: cleanupAdapter,
      protectedPaths: options.protectedPaths,
      now,
      hostLock: prepared.hostLock,
      checksPassed,
      checks,
      ...(options.publishBuildCache ? { publishBuildCache: true } : {}),
      ...(options.buildMetadataPath ? { buildMetadataPath: options.buildMetadataPath } : {}),
      ...(options.expectedBuild ? { expectedBuild: options.expectedBuild } : {}),
      ...(options.cacheRoot ? { cacheRoot: options.cacheRoot } : {}),
    };
    finish = finishRun(finishOptions);
  } catch (error) {
    const fallback = finalizeRun({
      stateRoot: options.stateRoot,
      runKey: identity.runKey,
      signingKey,
      adapter: cleanupAdapter,
      protectedPaths: options.protectedPaths,
      now,
      hostLock: prepared.hostLock,
    });
    finish = { ...fallback, publishedCacheKeys: [] };
    if (jobError === undefined) {
      jobError = error instanceof Error ? error.message : String(error);
    }
  }
  const publishedCacheKeys = "publishedCacheKeys" in finish ? finish.publishedCacheKeys : [];
  const promotionAllowed =
    jobError === undefined &&
    assignment !== undefined &&
    assignmentEvidenceVerified &&
    checks.length > 0 &&
    checks.every((check) => check.result === "success") &&
    finish.cleanup.ok;
  const receiverVmDestroyed =
    handle !== undefined && !finish.cleanup.residue.some((entry) => entry.startsWith("vm:"));
  return {
    started: prepared,
    checks,
    ...(jobError ? { jobError } : {}),
    evidence: finish.evidence,
    evidenceFile: finish.evidenceFile,
    cleanup: finish.cleanup,
    publishedCacheKeys,
    promotionAllowed,
    ...(assignment ? { assignment } : {}),
    ...(assignmentEvidenceFile ? { assignmentEvidenceFile } : {}),
    receiverVmDestroyed,
    gpuRuntimeProvisioned,
  };
}

export function finalizeSupervisedRun(options: {
  stateRoot: string;
  runKey: string;
  signingKey: string;
  docker?: boolean | undefined;
  protectedPaths?: string[] | undefined;
  runner?: CommandRunner | undefined;
  now?: (() => Date) | undefined;
  hostLock?: HostLockHandle | undefined;
}): {
  evidence: CleanupEvidence;
  evidenceFile: string;
  cleanup: CleanupResult;
} {
  const adapter = options.docker
    ? createDockerCleanupAdapter({ runner: options.runner })
    : undefined;
  return finalizeRun({
    stateRoot: options.stateRoot,
    runKey: options.runKey,
    signingKey: options.signingKey,
    adapter,
    protectedPaths: options.protectedPaths,
    now: options.now,
    hostLock: options.hostLock,
  });
}

export function watchdogSupervisedRuns(
  options: SupervisorHostConfig & {
    workRoot: string;
    docker?: boolean | undefined;
    protectedPaths?: string[] | undefined;
  },
): WatchdogReport {
  requireSigningKey(options);
  const adapter =
    options.cleanupAdapter ??
    (options.docker ? createDockerCleanupAdapter({ runner: options.runner }) : undefined);
  return runWatchdog({
    stateRoot: options.stateRoot,
    signingKey: options.signingKey,
    adapter,
    workRoot: options.workRoot,
    protectedPaths: options.protectedPaths,
    now: options.now,
  });
}

export function verifySupervisedPromotion(options: {
  stateRoot: string;
  runId: string;
  runAttempt: string | number;
  sha: string;
  signingKey: string;
  checks: BuildCheckResult[];
  mainSha?: string | undefined;
  requireAssignment?: boolean | undefined;
  now?: (() => Date) | undefined;
}): { ok: boolean; errors: string[] } {
  const identity = validateRunIdentity(options.runId, options.runAttempt);
  const gate = verifyPromotionGate({
    stateRoot: options.stateRoot,
    runId: identity.runId,
    runAttempt: identity.runAttempt,
    sha: options.sha,
    signingKey: options.signingKey,
    checks: options.checks,
    ...(options.mainSha ? { mainSha: options.mainSha } : {}),
    ...(options.requireAssignment ? { requireAssignment: options.requireAssignment } : {}),
    now: options.now,
  });
  return { ok: gate.ok, errors: gate.errors };
}

export function approveBuildCachePublication(options: {
  cacheRoot: string;
  quarantineRoot: string;
  metadataPath: string;
  checksPassed: boolean;
  checks?: BuildCheckResult[] | undefined;
  expected: {
    runId: string;
    runAttempt: string;
    sha: string;
    targetId: string;
    platform: string;
    imageDigest: string;
  };
  stateRoot?: string | undefined;
  signingKey?: string | undefined;
  now?: (() => Date) | undefined;
  publisherId?: string | undefined;
}): CacheManifest {
  if (options.stateRoot && options.signingKey) {
    const verify = verifyCleanupEvidenceFile({
      stateRoot: options.stateRoot,
      runKey: `${options.expected.runId}-${options.expected.runAttempt}`,
      signingKey: options.signingKey,
      expected: {
        runId: options.expected.runId,
        runAttempt: options.expected.runAttempt,
        sha: options.expected.sha,
      },
    });
    if (!verify.ok) {
      throw new CacheError(`Bukti cleanup belum valid: ${verify.errors.join("; ")}`);
    }
  }
  return publishBuildCache(options);
}

export function sanitizeDiagnosticText(
  text: string,
  options: {
    secrets?: string[] | undefined;
    maxLength?: number | undefined;
  } = {},
): string {
  let sanitized = text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(
      /(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(/(\b(?:cookie|set-cookie)\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/g, "$1[REDACTED]@")
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|session[_-]?secret|authorization|credential)[A-Za-z0-9_-]*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b/g,
      "[REDACTED_TOKEN]",
    );
  for (const secret of options.secrets ?? []) {
    if (!secret) continue;
    sanitized = sanitized.split(secret).join("[REDACTED]");
  }
  const maxLength = options.maxLength ?? 64 * 1024;
  if (sanitized.length > maxLength) {
    const marker = "\n...[dipotong]...\n";
    const budget = Math.max(0, maxLength - marker.length);
    const headLength = Math.min(Math.floor(budget / 3), 1_200);
    const tailLength = budget - headLength;
    sanitized = `${sanitized.slice(0, headLength)}${marker}${
      tailLength > 0 ? sanitized.slice(-tailLength) : ""
    }`;
  }
  return sanitized;
}

export function writeSanitizedDiagnostic(options: {
  directory: string;
  name: string;
  content: string;
  secrets?: string[] | undefined;
  maxLength?: number | undefined;
}): string {
  const safeName = options.name.replace(/[^A-Za-z0-9_.-]+/g, "-");
  const file = safeJoin(options.directory, `${safeName}.log`);
  ensureDir(options.directory, 0o700);
  atomicWriteFile(
    file,
    sanitizeDiagnosticText(options.content, {
      secrets: options.secrets,
      maxLength: options.maxLength,
    }),
    { mode: 0o600 },
  );
  return file;
}

export const TRUSTED_STAGING_SUITE_TIMEOUT_MS = 160 * 60 * 1000;

const FORBIDDEN_SUITE_EXTRA_ENV_KEY =
  /(?:PRIVATE_KEY|SSH|HMAC|SIGNING|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|RUNNER_TRACKING_ID|RUNNER_TEMP|RUNNER_NAME|GITHUB_ACTIONS|GEMASTIK_JIT_RECEIVER_VM)/i;

const DEFAULT_SUITE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export function resolveSuiteRuntimePath(options: {
  execPath: string;
  inheritedPath: string;
  pythonVenvBin: string | null;
  platform?: NodeJS.Platform | undefined;
}): { ok: true; path: string } | { ok: false; error: string } {
  const platform = options.platform ?? process.platform;
  const nodeDir = path.dirname(options.execPath);
  const nodeName = platform === "win32" ? "node.exe" : "node";
  const npmName = platform === "win32" ? "npm.cmd" : "npm";
  const nodeCommand = path.join(nodeDir, nodeName);
  const npmCommand = path.join(nodeDir, npmName);
  try {
    const nodeStat = statSync(nodeCommand);
    if (!nodeStat.isFile()) {
      return { ok: false, error: `Node suite bukan berkas reguler: ${nodeCommand}` };
    }
    if (platform !== "win32") accessSync(nodeCommand, constants.X_OK);
    if (realpathSync(nodeCommand) !== realpathSync(options.execPath)) {
      return { ok: false, error: `Node suite tidak menunjuk process.execPath: ${nodeCommand}` };
    }
    const npmStat = statSync(npmCommand);
    if (!npmStat.isFile()) {
      return { ok: false, error: `npm suite bukan berkas reguler: ${npmCommand}` };
    }
    if (platform !== "win32") accessSync(npmCommand, constants.X_OK);
  } catch (error) {
    return {
      ok: false,
      error: `Toolchain Node/npm suite tidak dapat diverifikasi: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  const inherited = (options.inheritedPath.trim() || DEFAULT_SUITE_PATH)
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry));
  const entries = [nodeDir];
  if (options.pythonVenvBin !== null) entries.push(options.pythonVenvBin);
  entries.push(...inherited);
  return { ok: true, path: [...new Set(entries)].join(path.delimiter) };
}

export interface TrustedStagingSuiteOptions {
  runner: CommandRunner;
  controllerRoot: string;
  candidateDir: string;
  runRoot: string;
  outputFile: string;
  identity: {
    runId: string;
    runAttempt: string;
    mainSha: string;
    candidateSha: string;
    repositoryFullName: string;
    repositoryId: number;
    correlationId: string;
    mode: "warm" | "cold";
    assignmentDigest: string;
    receiverVmName: string;
    gpuRuntimeName: string;
  };
  dockerHost?: string | undefined;
  buildCacheRoot?: string | undefined;
  timeoutMs?: number | undefined;
  extraEnv?: Record<string, string> | undefined;
  inspectionContext?: {
    stateRoot: string;
    inventoryFile: string;
    runKey: string;
    candidateSha: string;
    runRoot: string;
  };
}

export function runTrustedStagingSuite(options: TrustedStagingSuiteOptions): SupervisedJobOutcome {
  let controllerRoot: string;
  try {
    controllerRoot = realpathSync(path.resolve(options.controllerRoot));
    if (!statSync(controllerRoot).isDirectory()) {
      throw new Error("Root pengendali bukan direktori");
    }
  } catch (error) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: `Direktori pengendali tidak dapat diverifikasi: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  const candidateDir = path.resolve(options.candidateDir);
  const runRoot = path.resolve(options.runRoot);
  const outputFile = path.resolve(options.outputFile);
  let script: string;
  try {
    script = safeJoin(controllerRoot, "infra", "ephemeral-staging", "scripts", "staging-suite.ts");
  } catch (error) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (!existsSync(script)) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: `Skrip suite pengendali tidak ditemukan: ${script}`,
    };
  }
  try {
    const scriptStat = lstatSync(script);
    if (scriptStat.isSymbolicLink() || !scriptStat.isFile()) {
      throw new Error("Skrip suite pengendali harus berkas reguler tanpa symlink");
    }
    if (realpathSync(script) !== script) {
      throw new Error("Skrip suite pengendali tidak boleh melewati symlink");
    }
  } catch (error) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const extraEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.extraEnv ?? {})) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || FORBIDDEN_SUITE_EXTRA_ENV_KEY.test(key)) continue;
    if (key.startsWith("STAGING_INSPECTION_")) continue;
    if (typeof value === "string") extraEnv[key] = value;
  }
  const inspectionEnv: Record<string, string> = {};
  if (options.inspectionContext) {
    const ctx = options.inspectionContext;
    if (
      !path.isAbsolute(ctx.stateRoot) ||
      !path.isAbsolute(ctx.inventoryFile) ||
      !path.isAbsolute(ctx.runRoot) ||
      /[\0\r\n]/.test(ctx.stateRoot + ctx.inventoryFile + ctx.runRoot) ||
      !/^[1-9][0-9]*-[1-9][0-9]*$/.test(ctx.runKey) ||
      !/^[0-9a-f]{40}$/.test(ctx.candidateSha) ||
      ctx.runKey !== `${options.identity.runId}-${options.identity.runAttempt}` ||
      ctx.candidateSha !== options.identity.candidateSha
    ) {
      return {
        checks: [{ name: "staging-suite", result: "failure" }],
        error: "Konteks inventaris inspeksi image tidak valid",
      };
    }
    inspectionEnv["STAGING_INSPECTION_STATE_ROOT"] = ctx.stateRoot;
    inspectionEnv["STAGING_INSPECTION_INVENTORY_FILE"] = ctx.inventoryFile;
    inspectionEnv["STAGING_INSPECTION_RUN_KEY"] = ctx.runKey;
    inspectionEnv["STAGING_INSPECTION_CANDIDATE_SHA"] = ctx.candidateSha;
    inspectionEnv["STAGING_INSPECTION_RUN_ROOT"] = ctx.runRoot;
  }
  const homeDir = path.join(runRoot, "home");
  const tmpDir = path.join(runRoot, "tmp");
  const npmCacheDir = path.join(runRoot, "cache", "npm");
  const playwrightCacheDir = path.join(runRoot, "cache", "playwright");
  const inheritedPath = process.env["PATH"]?.trim() ?? "";
  const pythonVenvBin = path.join(homedir(), ".gemastik", "venv", "bin");
  const resolvedPath = resolveSuiteRuntimePath({
    execPath: process.execPath,
    inheritedPath,
    pythonVenvBin: process.platform === "linux" && existsSync(pythonVenvBin) ? pythonVenvBin : null,
  });
  if (!resolvedPath.ok) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: `Toolchain suite staging tidak valid: ${resolvedPath.error}`,
    };
  }
  const suitePath = resolvedPath.path;
  const env: Record<string, string> = {
    ...extraEnv,
    ...inspectionEnv,
    PATH: suitePath,
    HOME: homeDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    XDG_CACHE_HOME: path.join(runRoot, "cache"),
    NPM_CONFIG_CACHE: npmCacheDir,
    npm_config_cache: npmCacheDir,
    PLAYWRIGHT_BROWSERS_PATH: playwrightCacheDir,
    STAGING_EXECUTION_RUNTIME: "supervisor-gpu-runtime",
    STAGING_ASSIGNMENT_DIGEST: options.identity.assignmentDigest,
    STAGING_RECEIVER_VM: options.identity.receiverVmName,
    STAGING_GPU_RUNTIME: options.identity.gpuRuntimeName,
    GITHUB_RUN_ID: options.identity.runId,
    GITHUB_RUN_ATTEMPT: options.identity.runAttempt,
    STAGING_RUN_KEY: `${options.identity.runId}-${options.identity.runAttempt}`,
    GITHUB_REPOSITORY: options.identity.repositoryFullName,
    GITHUB_REPOSITORY_ID: String(options.identity.repositoryId),
    CANDIDATE_SHA: options.identity.candidateSha,
    EXPECTED_MAIN_SHA: options.identity.mainSha,
    CORRELATION_ID: options.identity.correlationId,
    MODE: options.identity.mode,
  };
  const dockerHost = options.dockerHost ?? process.env["DOCKER_HOST"];
  if (dockerHost) {
    if (!dockerHost.startsWith("unix:///") || process.env["DOCKER_CONTEXT"]) {
      return {
        checks: [{ name: "staging-suite", result: "failure" }],
        error: "DOCKER_HOST suite staging harus berupa socket Unix rootless tanpa DOCKER_CONTEXT",
      };
    }
    env["DOCKER_HOST"] = dockerHost;
  }
  try {
    ensureDir(homeDir, 0o700);
    ensureDir(tmpDir, 0o700);
    ensureDir(npmCacheDir, 0o700);
    ensureDir(playwrightCacheDir, 0o700);
  } catch (error) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  let buildCacheRoot: string | undefined;
  if (options.buildCacheRoot !== undefined) {
    if (!path.isAbsolute(options.buildCacheRoot) || /[\0\r\n]/.test(options.buildCacheRoot)) {
      return {
        checks: [{ name: "staging-suite", result: "failure" }],
        error: "buildCacheRoot suite staging wajib path absolut",
      };
    }
    try {
      const resolved = realpathSync(path.resolve(options.buildCacheRoot));
      const stat = lstatSync(resolved);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return {
          checks: [{ name: "staging-suite", result: "failure" }],
          error: "buildCacheRoot suite staging harus direktori reguler",
        };
      }
      buildCacheRoot = resolved;
    } catch (error) {
      return {
        checks: [{ name: "staging-suite", result: "failure" }],
        error: `buildCacheRoot suite staging tidak dapat diverifikasi: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }
  const suiteArgs = [
    script,
    "--run-root",
    runRoot,
    "--candidate-dir",
    candidateDir,
    "--controller-root",
    controllerRoot,
    "--output",
    outputFile,
  ];
  if (options.identity.mode === "warm" && buildCacheRoot !== undefined) {
    suiteArgs.push("--build-cache-root", buildCacheRoot);
  }
  const result = options.runner.run(process.execPath, suiteArgs, {
    cwd: candidateDir,
    env,
    timeoutMs: options.timeoutMs ?? TRUSTED_STAGING_SUITE_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    const combinedOutput = [result.stdout, result.stderr].join("\n").trim();
    let diagnosticDetail = "";
    try {
      const detailFile = path.join(runRoot, "logs", "staging-suite-error.log");
      if (existsSync(detailFile)) diagnosticDetail = readFileSync(detailFile, "utf8").trim();
    } catch {
      void 0;
    }
    const detail = [combinedOutput, diagnosticDetail].filter(Boolean).join("\n");
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: sanitizeDiagnosticText(
        result.error ??
          `suite staging gagal (kode ${String(result.status ?? "unknown")}): ${detail}`,
      ),
    };
  }
  if (!existsSync(outputFile)) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: "Bukti suite staging tidak dihasilkan",
    };
  }
  let raw: unknown;
  try {
    raw = readJsonFile(outputFile);
  } catch (error) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: `Bukti suite staging rusak: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!isRecord(raw)) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: "Struktur bukti suite staging tidak valid",
    };
  }
  const execution = isRecord(raw["execution"]) ? raw["execution"] : {};
  if (
    raw["candidateSha"] !== options.identity.candidateSha ||
    raw["expectedMainSha"] !== options.identity.mainSha ||
    String(raw["runId"]) !== options.identity.runId ||
    String(raw["runAttempt"]) !== options.identity.runAttempt ||
    raw["assignmentDigest"] !== options.identity.assignmentDigest ||
    execution["runtime"] !== "supervisor-gpu-runtime" ||
    execution["receiverVm"] !== options.identity.receiverVmName ||
    execution["gpuRuntime"] !== options.identity.gpuRuntimeName ||
    execution["runnerVmSeparated"] !== true
  ) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error:
        "Bukti suite staging tidak terikat pada identitas run, penugasan, dan pemisahan runtime",
    };
  }
  if (!isUnknownArray(raw["checks"]) || raw["checks"].length === 0) {
    return {
      checks: [{ name: "staging-suite", result: "failure" }],
      error: "Daftar pemeriksaan suite staging kosong",
    };
  }
  const checks: BuildCheckResult[] = [];
  for (const entry of raw["checks"]) {
    if (!isRecord(entry) || typeof entry["name"] !== "string" || !entry["name"]) {
      return {
        checks: [{ name: "staging-suite", result: "failure" }],
        error: "Entri pemeriksaan suite staging tidak valid",
      };
    }
    const resultValue: BuildCheckResult["result"] =
      entry["status"] === "success"
        ? "success"
        : entry["status"] === "skipped"
          ? "skipped"
          : entry["status"] === "cancelled"
            ? "cancelled"
            : "failure";
    checks.push({ name: entry["name"], result: resultValue });
  }
  const failed = checks.filter((entry) => entry.result !== "success");
  return {
    checks,
    ...(failed.length > 0
      ? {
          error: `Pemeriksaan suite tidak sukses: ${failed
            .map((entry) => `${entry.name}=${entry.result}`)
            .join(", ")}`,
        }
      : {}),
  };
}

function parseCli(argv: string[]): {
  command: string;
  options: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? "";
    if (!arg.startsWith("--")) throw new RuntimeError(`Argumen tidak dikenal: ${arg}`);
    const key = arg.slice(2);
    const next = rest[index + 1];
    if (next === undefined || next.startsWith("--")) {
      options[key] = true;
    } else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

function requiredOption(options: Record<string, string | boolean>, key: string): string {
  const value = options[key];
  if (typeof value !== "string" || !value) throw new RuntimeError(`Opsi --${key} wajib diisi`);
  return value;
}

function optionalOption(
  options: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const value = options[key];
  return typeof value === "string" ? value : undefined;
}

function signingKeyFromOptions(options: Record<string, string | boolean>): string {
  const envName = optionalOption(options, "signing-key-env");
  const file = optionalOption(options, "signing-key-file");
  if (envName) {
    const value = process.env[envName];
    if (!value) throw new RuntimeError(`Variabel lingkungan ${envName} kosong`);
    return value;
  }
  if (file) return makeSigningKey({ file });
  throw new RuntimeError("Sertakan --signing-key-file atau --signing-key-env");
}

function parseChecksOption(options: Record<string, string | boolean>): BuildCheckResult[] {
  const file = optionalOption(options, "checks-file");
  const rawText = optionalOption(options, "checks-json");
  let raw: unknown;
  if (file) {
    if (!existsSync(file)) throw new RuntimeError(`Berkas pemeriksaan tidak ditemukan: ${file}`);
    raw = readJsonFile(file);
  } else if (rawText) {
    raw = JSON.parse(rawText) as unknown;
  } else {
    return [];
  }
  const list = isRecord(raw) ? raw["checks"] : raw;
  if (!isUnknownArray(list)) throw new RuntimeError("Daftar pemeriksaan harus berupa array");
  return list
    .filter(isRecord)
    .map((item) => {
      const resultValue: BuildCheckResult["result"] =
        item["result"] === "success" ||
        item["result"] === "failure" ||
        item["result"] === "cancelled" ||
        item["result"] === "skipped"
          ? item["result"]
          : "failure";
      return {
        name: typeof item["name"] === "string" ? item["name"] : "",
        result: resultValue,
      };
    })
    .filter((item) => item.name.length > 0);
}

function supervisorUsage(): string {
  return [
    "Pemakaian: node scripts/ephemeral-staging/supervisor.ts <perintah> [opsi]",
    "Perintah:",
    "  preflight --cache-root <dir> --model-storage-root <dir> [--models-lock <path>] [--reranker-manifest <path>] [--require-models] [--state-root <dir>]",
    "  prepare --state-root <dir> --work-root <dir> --repo-root <dir> --run-id <id> --run-attempt <n> --sha <sha> --signing-key-file <path> [--base-sha <sha>] [--cache-root <dir>] [--cold] [--prepare-only]",
    "  start --state-root <dir> --work-root <dir> --repo-root <dir> --run-id <id> --run-attempt <n> --sha <sha> --signing-key-file <path> [--cold]",
    "  finalize --state-root <dir> --run-key <key> --signing-key-file <path> [--docker]",
    "  watchdog --state-root <dir> --work-root <dir> --signing-key-file <path> [--docker]",
    "  verify-cleanup --state-root <dir> --run-id <id> --run-attempt <n> --sha <sha> --signing-key-file <path>",
    "  verify-promotion --state-root <dir> --run-id <id> --run-attempt <n> --sha <sha> --signing-key-file <path> --checks-file <path> [--main-sha <sha>] [--require-assignment]",
    "  sanitize --input <path> --output <path> [--secret <value>]",
  ].join("\n");
}

function supervisorCliMain(): void {
  const { command, options } = parseCli(process.argv.slice(2));
  if (command === "help" || options["help"] === true) {
    console.log(supervisorUsage());
    return;
  }
  const provisionDocker =
    command === "start" &&
    options["prepare-only"] !== true &&
    (options["docker"] === true ||
      options["provision"] === true ||
      process.env["EPHEMERAL_STAGING_PROVISION"] === "1");
  const cleanDocker =
    (command === "finalize" || command === "watchdog") && options["docker"] === true;
  if (provisionDocker || cleanDocker) {
    const socket = process.env["DOCKER_HOST"];
    if (!socket?.startsWith("unix:///") || process.env["DOCKER_CONTEXT"]) {
      throw new RuntimeError("Supervisor memerlukan socket Unix Docker staging yang eksplisit");
    }
    const info = defaultCommandRunner.run(
      "docker",
      ["--host", socket, "info", "--format", "{{range .SecurityOptions}}{{println .}}{{end}}"],
      { timeoutMs: 15_000 },
    );
    if (info.status !== 0 || !info.stdout.split(/\r?\n/).includes("name=rootless")) {
      throw new RuntimeError("Docker staging rootless tidak terverifikasi");
    }
  }
  if (command === "preflight") {
    const rerankerPath = optionalOption(options, "reranker-manifest");
    const result = supervisorPreflight({
      cacheRoot: requiredOption(options, "cache-root"),
      modelStorageRoot: requiredOption(options, "model-storage-root"),
      modelsLockPath: optionalOption(options, "models-lock"),
      ...(rerankerPath ? { rerankerManifest: readJsonFile(rerankerPath) } : {}),
      requireRerankerManifest: options["require-reranker-manifest"] === true,
      requireModelCache: options["require-models"] === true,
      stateRoot: optionalOption(options, "state-root"),
      mode: options["cold"] === true ? "cold" : "warm",
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "prepare" || command === "start") {
    signingKeyFromOptions(options);
    const stateRoot = requiredOption(options, "state-root");
    const workRoot = requiredOption(options, "work-root");
    const repoRoot = requiredOption(options, "repo-root");
    const started = startRun({
      stateRoot,
      workRoot,
      repoRoot,
      cacheRoot: optionalOption(options, "cache-root"),
      modelStorageRoot: optionalOption(options, "model-storage-root"),
      runId: requiredOption(options, "run-id"),
      runAttempt: requiredOption(options, "run-attempt"),
      sha: requiredOption(options, "sha"),
      baseSha: optionalOption(options, "base-sha"),
      owner: optionalOption(options, "owner"),
      mode: options["cold"] === true ? "cold" : "warm",
      backend: provisionDocker ? createDockerRuntimeBackend() : preparationOnlyBackend,
    });
    process.stdout.write(
      JSON.stringify(
        {
          runKey: started.identity.runKey,
          paths: started.paths,
          overrides: started.overrides.files,
          status: started.inventory.status,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }
  if (command === "finalize") {
    const signingKey = signingKeyFromOptions(options);
    const result = finalizeSupervisedRun({
      stateRoot: requiredOption(options, "state-root"),
      runKey: requiredOption(options, "run-key"),
      signingKey,
      docker: options["docker"] === true,
    });
    process.stdout.write(JSON.stringify(result.evidence, null, 2) + "\n");
    if (!result.cleanup.ok) process.exitCode = 1;
    return;
  }
  if (command === "watchdog") {
    const signingKey = signingKeyFromOptions(options);
    const report = watchdogSupervisedRuns({
      stateRoot: requiredOption(options, "state-root"),
      workRoot: requiredOption(options, "work-root"),
      signingKey,
      docker: options["docker"] === true,
    });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (report.failed.length > 0 || report.errors.length > 0) process.exitCode = 1;
    return;
  }
  if (command === "verify-cleanup") {
    const signingKey = signingKeyFromOptions(options);
    const result = verifyCleanupEvidenceFile({
      stateRoot: requiredOption(options, "state-root"),
      runKey: `${requiredOption(options, "run-id")}-${requiredOption(options, "run-attempt")}`,
      signingKey,
      expected: {
        runId: requiredOption(options, "run-id"),
        runAttempt: requiredOption(options, "run-attempt"),
        sha: requiredOption(options, "sha"),
      },
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "verify-promotion") {
    const mainSha = optionalOption(options, "main-sha");
    const result = verifySupervisedPromotion({
      stateRoot: requiredOption(options, "state-root"),
      runId: requiredOption(options, "run-id"),
      runAttempt: requiredOption(options, "run-attempt"),
      sha: requiredOption(options, "sha"),
      signingKey: signingKeyFromOptions(options),
      checks: parseChecksOption(options),
      ...(mainSha ? { mainSha } : {}),
      ...(options["require-assignment"] === true ? { requireAssignment: true } : {}),
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "sanitize") {
    const input = requiredOption(options, "input");
    const output = requiredOption(options, "output");
    const secret = optionalOption(options, "secret");
    const sanitized = sanitizeDiagnosticText(readFileSync(input, "utf8"), {
      secrets: secret ? [secret] : [],
    });
    ensureDir(path.dirname(output));
    atomicWriteFile(output, sanitized, { mode: 0o600 });
    return;
  }
  throw new RuntimeError(`Perintah supervisor tidak dikenal: ${command}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    supervisorCliMain();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
