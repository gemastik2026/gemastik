import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { verifyRunnerAssignmentEvidenceFile } from "./assignment.ts";
import type { RunnerProvisioningPayload, SignedRunnerProvisioningRecord } from "./assignment.ts";
import { writeRunnerProvisioningRecord } from "./assignment.ts";
import {
  createBrokerInventoryManifest,
  signBrokerCleanupEvidence,
  signStagingEvidence,
  validateStagingEvidence,
  verifyBrokerCleanupEvidence,
} from "./broker-evidence.ts";
import type {
  BrokerCleanupEvidence,
  BrokerCleanupEvidencePayload,
  BrokerInventoryResource,
  StagingEvidenceExpectation,
} from "./broker-evidence.ts";
import type {
  BrokerLauncherAdapter,
  BrokerSupervisorAdapter,
  BrokerSupervisorPreflightResult,
} from "./broker-adapters.ts";
import { assertRequestMatchesConfig } from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import { BrokerError, requestBindingDigest, runnerNonceFromLabel } from "./broker-request.ts";
import type {
  FinalizeRequest,
  LaunchJitRunnerRequest,
  ProvisionRequest,
  StagingEvidenceRequest,
} from "./broker-request.ts";
import { assertMaintenanceAllowsAdmission } from "./maintenance-lock.ts";
import { releaseOciBuildRunLeases } from "./oci-build-cache.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import {
  BrokerStateStore,
  acquireOrResumeBrokerHostLock,
  addBrokerResource,
  assertBrokerHostLockHeld,
  brokerCleanupEvidenceFile,
  createBrokerState,
  leaseIsActive,
  refreshedLease,
  releaseBrokerHostLock,
  requireActiveBrokerLease,
} from "./broker-state.ts";
import type { BrokerRunState } from "./broker-state.ts";
import {
  buildGpuRuntimeSpec,
  buildJitReceiverVmSpec,
  validateIsolationPair,
  verifyObservedReceiverVm,
} from "./isolation.ts";
import {
  clearHostQuarantine,
  getHostQuarantine,
  quarantineHost,
  releaseHostLock,
  validateRunIdentity,
} from "./runtime.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  randomToken,
  readJsonFile,
  sha256Text,
  stableDigest,
} from "./util.ts";

export interface BrokerCommandContext {
  config: BrokerConfig;
  signingKey: string;
  launcher: BrokerLauncherAdapter;
  supervisor: BrokerSupervisorAdapter;
  store?: BrokerStateStore | undefined;
  now?: (() => Date) | undefined;
  createGpuNonce?: (() => string) | undefined;
}

export interface ProvisionResponse {
  ok: true;
  action: "provision";
  runKey: string;
  status: BrokerRunState["status"];
  idempotent: boolean;
  leaseExpiresAt: string;
}

export interface LaunchResponse {
  ok: true;
  action: "launch-jit-runner";
  runKey: string;
  receiverVmName: string;
  gpuRuntimeName: string;
  supervisorHandle: string;
  leaseExpiresAt: string;
}

export interface FinalizeResponse {
  exitCode: number;
  evidence: BrokerCleanupEvidence;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stateStore(context: BrokerCommandContext): BrokerStateStore {
  return context.store ?? new BrokerStateStore(context.config.stateRoot, context.now);
}

function nowOf(context: BrokerCommandContext): () => Date {
  return context.now ?? (() => new Date());
}

function withPreviewQueue<T>(
  config: BrokerConfig,
  now: (() => Date) | undefined,
  callback: (queue: PreviewQueueStore | null) => T,
): T {
  if (config.previewQueueRoot === null) return callback(null);
  const queue = new PreviewQueueStore({ stateRoot: config.previewQueueRoot, now });
  try {
    return callback(queue);
  } finally {
    queue.close();
  }
}

function assertQuarantineAbsent(stateRoot: string): void {
  const quarantine = getHostQuarantine(stateRoot);
  if (quarantine) {
    fail(
      `Host dikarantina sejak ${quarantine.quarantinedAt}: ${quarantine.reason}. Bersihkan residu sebelum provisioning baru.`,
    );
  }
}

function requireStateBinding(
  state: BrokerRunState,
  request: ProvisionRequest | LaunchJitRunnerRequest | StagingEvidenceRequest | FinalizeRequest,
): void {
  if (state.bindingDigest !== requestBindingDigest(request)) {
    fail("Identitas permintaan tidak cocok dengan state lease broker");
  }
  const expectedStagingJobId = request.action === "finalize" ? request.stagingJobId : request.jobId;
  if (
    state.runKey !== request.runKey ||
    state.runId !== String(request.runId) ||
    state.runAttempt !== String(request.runAttempt) ||
    state.stagingJobId !== expectedStagingJobId ||
    state.runnerId !== request.runnerId ||
    state.runnerLabel !== request.runnerLabel ||
    state.candidateSha !== request.candidateSha ||
    state.expectedMainSha !== request.expectedMainSha ||
    state.correlationId !== request.correlationId ||
    state.mode !== request.mode ||
    state.promotionEnabled !== request.promotionEnabled ||
    state.repository !== request.repository ||
    state.repositoryId !== request.repositoryId
  ) {
    fail("Field identitas state broker tidak cocok dengan permintaan");
  }
}

export async function provisionBroker(
  request: ProvisionRequest,
  context: BrokerCommandContext,
): Promise<ProvisionResponse> {
  assertRequestMatchesConfig(request, context.config);
  const config = context.config;
  const now = nowOf(context);
  const nowDate = now();
  const store = stateStore(context);
  const bindingDigest = requestBindingDigest(request);

  assertMaintenanceAllowsAdmission(config.stateRoot, nowDate, "Provisioning nightly");
  assertQuarantineAbsent(config.stateRoot);
  withPreviewQueue(config, now, (queue) => {
    if (queue === null) return;
    queue.assertNightlyReservation({
      repositoryId: request.repositoryId,
      runId: request.runId,
      runAttempt: request.runAttempt,
      candidateSha: request.candidateSha,
      expectedMainSha: request.expectedMainSha,
    });
  });

  const existing = store.read(request.runKey);
  if (existing) {
    requireStateBinding(existing, request);
    if (existing.status === "cleaned" || existing.status === "failed") {
      fail(`State broker untuk ${request.runKey} sudah berstatus ${existing.status}`);
    }
    if (!leaseIsActive(existing, nowDate)) {
      fail("Lease broker sudah kedaluwarsa; jalankan finalisasi sebelum provisioning ulang");
    }
    assertBrokerHostLockHeld(config.stateRoot, request.runKey, config.hostLockTtlMs, nowDate, now);
    const refreshed = store.update(request.runKey, (current) => ({
      ...current,
      lease: refreshedLease(current, nowDate, config.leaseTtlMs),
    }));
    return {
      ok: true,
      action: "provision",
      runKey: request.runKey,
      status: refreshed.status,
      idempotent: true,
      leaseExpiresAt: refreshed.lease.expiresAt,
    };
  }

  const unclean = store
    .listStates()
    .filter((state) => state.runKey !== request.runKey && state.status !== "cleaned");
  if (unclean.length > 0) {
    fail(
      `Run lain belum dibersihkan: ${unclean
        .map((state) => `${state.runKey} (${state.status})`)
        .join(", ")}`,
    );
  }

  let preflight: BrokerSupervisorPreflightResult;
  try {
    preflight = await context.supervisor.preflight({
      config,
      request,
      now: nowDate,
    });
  } catch (error) {
    fail(`Preflight supervisor gagal: ${safeErrorMessage(error)}`);
  }
  if (!preflight.ok || preflight.errors.length > 0) {
    fail(`Preflight supervisor menolak provisioning: ${preflight.errors.join("; ")}`);
  }

  const hostLock = acquireOrResumeBrokerHostLock(
    config.stateRoot,
    request.runKey,
    config.hostLockTtlMs,
    nowDate,
    now,
  );
  try {
    withPreviewQueue(config, now, (queue) => {
      if (queue === null) return;
      queue.activateNightlyProvision({
        repositoryId: request.repositoryId,
        runId: request.runId,
        runAttempt: request.runAttempt,
        candidateSha: request.candidateSha,
        expectedMainSha: request.expectedMainSha,
        now: nowDate,
      });
    });
    const state = createBrokerState(request, bindingDigest, nowDate, config.leaseTtlMs);
    store.create(state);
    return {
      ok: true,
      action: "provision",
      runKey: state.runKey,
      status: state.status,
      idempotent: false,
      leaseExpiresAt: state.lease.expiresAt,
    };
  } catch (error) {
    releaseHostLock(hostLock);
    throw error;
  }
}

function markStateFailed(store: BrokerStateStore, runKey: string, message: string): void {
  try {
    store.update(runKey, (current) => ({
      ...current,
      status: "failed",
      lastError: message,
    }));
  } catch {
    return;
  }
}

export async function launchJitRunner(
  request: LaunchJitRunnerRequest,
  context: BrokerCommandContext,
): Promise<LaunchResponse> {
  assertRequestMatchesConfig(request, context.config);
  const config = context.config;
  const now = nowOf(context);
  const nowDate = now();
  const store = stateStore(context);
  assertMaintenanceAllowsAdmission(config.stateRoot, nowDate, "Peluncuran JIT runner");
  const state = store.read(request.runKey);
  if (!state) fail("State provision broker tidak ditemukan untuk run ini");
  requireStateBinding(state, request);
  if (state.status !== "provisioned") {
    fail(`Launch JIT ditolak karena status run sudah ${state.status}`);
  }
  requireActiveBrokerLease(state, nowDate, "Launch JIT");
  assertBrokerHostLockHeld(config.stateRoot, request.runKey, config.hostLockTtlMs, nowDate, now);
  if (state.receiverVm !== null || state.supervisorHandle !== null) {
    fail("VM penerima atau supervisor sudah tercatat untuk run ini");
  }

  const nonce = runnerNonceFromLabel(request.runnerLabel, request.runKey);
  const receiverVm = buildJitReceiverVmSpec({
    runId: String(request.runId),
    runAttempt: String(request.runAttempt),
    nonce,
  });
  if (receiverVm.runnerLabel !== request.runnerLabel) {
    fail("Spesifikasi label VM penerima tidak cocok dengan permintaan");
  }
  const gpuNonce = (context.createGpuNonce ?? (() => randomToken(12)))();
  const gpuRuntime = buildGpuRuntimeSpec({
    runId: String(request.runId),
    runAttempt: String(request.runAttempt),
    gpuDevices: config.gpuDevices,
    nonce: gpuNonce,
  });
  const isolation = validateIsolationPair(receiverVm, gpuRuntime);
  if (!isolation.ok) fail(`Isolasi runtime tidak valid: ${isolation.errors.join("; ")}`);

  let launched: {
    handle: Awaited<ReturnType<BrokerLauncherAdapter["launch"]>>["handle"];
    observed: unknown;
  };
  try {
    launched = await context.launcher.launch({
      spec: receiverVm,
      jitConfig: request.jitConfig,
      runKey: request.runKey,
      runnerId: request.runnerId,
      runnerLabel: request.runnerLabel,
    });
  } catch (error) {
    const message = `Gagal meluncurkan VM penerima JIT: ${safeErrorMessage(error)}`;
    markStateFailed(store, request.runKey, message);
    fail(message);
  }
  const observedCheck = verifyObservedReceiverVm({
    handle: launched.handle,
    spec: receiverVm,
    observed: launched.observed,
  });
  if (!observedCheck.ok) {
    const destroyed = await context.launcher.destroy(launched.handle, request.runKey);
    const message = `Observasi VM penerima tidak valid: ${observedCheck.errors.join("; ")}`;
    if (!destroyed.ok) {
      quarantineHost({
        stateRoot: config.stateRoot,
        identity: validateRunIdentity(String(request.runId), String(request.runAttempt)),
        sha: request.candidateSha,
        reason: "VM penerima gagal diverifikasi dan gagal dimusnahkan",
        residue: [`vm:${launched.handle.vmName}`],
        now,
      });
    }
    markStateFailed(store, request.runKey, message);
    fail(message);
  }

  const provisioningPayload: RunnerProvisioningPayload = {
    schemaVersion: 1,
    repositoryId: request.repositoryId,
    repositoryFullName: request.repository,
    workflowPath: config.workflowPath,
    event: request.event,
    ref: request.ref,
    mainSha: request.expectedMainSha,
    candidateSha: request.candidateSha,
    runId: String(request.runId),
    runAttempt: String(request.runAttempt),
    runKey: request.runKey,
    jobName: config.stagingJobName,
    runnerId: request.runnerId,
    runnerName: `gemastik-${request.runnerLabel}`,
    runnerLabel: request.runnerLabel,
    labels: ["self-hosted", "linux", "x64", request.runnerLabel],
    receiverVmName: launched.handle.vmName,
    receiverVmId: launched.handle.vmId,
    correlationId: request.correlationId,
    createdAt: nowDate.toISOString(),
    expiresAt: new Date(nowDate.getTime() + config.assignmentTimeoutMs + 60_000).toISOString(),
  };
  let provisioning: { file: string; record: SignedRunnerProvisioningRecord };
  try {
    provisioning = writeRunnerProvisioningRecord({
      stateRoot: config.stateRoot,
      record: provisioningPayload,
      signingKey: context.signingKey,
      now,
    });
  } catch (error) {
    const destroyed = await context.launcher.destroy(launched.handle, request.runKey);
    const message = `Gagal mencatat provisioning runner: ${safeErrorMessage(error)}`;
    if (!destroyed.ok) {
      quarantineHost({
        stateRoot: config.stateRoot,
        identity: validateRunIdentity(String(request.runId), String(request.runAttempt)),
        sha: request.candidateSha,
        reason: "Pencatatan provisioning gagal dan VM tidak dapat dimusnahkan",
        residue: [`vm:${launched.handle.vmName}`],
        now,
      });
    }
    markStateFailed(store, request.runKey, message);
    fail(message);
  }

  let launchedState: BrokerRunState;
  try {
    launchedState = store.update(request.runKey, (current) => ({
      ...current,
      receiverVm: {
        vmName: launched.handle.vmName,
        vmId: launched.handle.vmId,
        nonce: launched.handle.nonce,
        runnerLabel: launched.handle.runnerLabel,
      },
      gpuRuntime: {
        runtimeName: gpuRuntime.runtimeName,
        nonce: gpuRuntime.nonce,
      },
      resources: addBrokerResource(
        current.resources,
        {
          kind: "vm",
          id: launched.handle.vmName,
          metadata: {
            vmId: launched.handle.vmId,
            runnerLabel: launched.handle.runnerLabel,
            nonce: launched.handle.nonce,
          },
        },
        nowDate,
      ),
      jitConfigDigest: sha256Text(request.jitConfig),
      lease: refreshedLease(current, nowDate, config.leaseTtlMs),
      lastError: null,
    }));
  } catch (error) {
    const destroyed = await context.launcher.destroy(launched.handle, request.runKey);
    if (!destroyed.ok) {
      quarantineHost({
        stateRoot: config.stateRoot,
        identity: validateRunIdentity(String(request.runId), String(request.runAttempt)),
        sha: request.candidateSha,
        reason: "State broker gagal diperbarui dan VM tidak dapat dimusnahkan",
        residue: [`vm:${launched.handle.vmName}`],
        now,
      });
    }
    fail(`Gagal memperbarui state broker: ${safeErrorMessage(error)}`);
  }

  let dispatch: { handle: string };
  try {
    dispatch = await context.supervisor.dispatch({
      config,
      state: launchedState,
      receiverVm,
      gpuRuntime,
      provisioning: provisioning.record,
    });
  } catch (error) {
    const message = `Dispatch supervisor gagal: ${safeErrorMessage(error)}`;
    markStateFailed(store, request.runKey, message);
    fail(message);
  }
  if (!isRecord(dispatch) || typeof dispatch.handle !== "string" || dispatch.handle.trim() === "") {
    const message = "Dispatch supervisor tidak mengembalikan handle";
    markStateFailed(store, request.runKey, message);
    fail(message);
  }

  const finalState = store.update(request.runKey, (current) => ({
    ...current,
    status: "launched",
    supervisorHandle: dispatch.handle,
    lease: refreshedLease(current, nowDate, config.leaseTtlMs),
    lastError: null,
  }));
  return {
    ok: true,
    action: "launch-jit-runner",
    runKey: finalState.runKey,
    receiverVmName: launched.handle.vmName,
    gpuRuntimeName: gpuRuntime.runtimeName,
    supervisorHandle: dispatch.handle,
    leaseExpiresAt: finalState.lease.expiresAt,
  };
}

function stagingExpectation(
  request: StagingEvidenceRequest,
  state: BrokerRunState,
  assignmentDigest: string,
): StagingEvidenceExpectation {
  if (!state.receiverVm || !state.gpuRuntime) {
    fail("State broker belum mengikat VM penerima dan runtime GPU");
  }
  return {
    repository: request.repository,
    repositoryId: request.repositoryId,
    runId: String(request.runId),
    runAttempt: String(request.runAttempt),
    runKey: request.runKey,
    candidateSha: request.candidateSha,
    expectedMainSha: request.expectedMainSha,
    correlationId: request.correlationId,
    mode: request.mode,
    assignmentDigest,
    receiverVmName: state.receiverVm.vmName,
    gpuRuntimeName: state.gpuRuntime.runtimeName,
    expectedStagingJobId: state.stagingJobId,
    runnerId: state.runnerId,
    runnerLabel: state.runnerLabel,
  };
}

export async function collectBrokerStagingEvidence(
  request: StagingEvidenceRequest,
  context: BrokerCommandContext,
): Promise<Record<string, unknown> & { hmac: string }> {
  assertRequestMatchesConfig(request, context.config);
  const config = context.config;
  const now = nowOf(context);
  const nowDate = now();
  const store = stateStore(context);
  const state = store.read(request.runKey);
  if (!state) fail("State broker tidak ditemukan untuk run ini");
  requireStateBinding(state, request);
  if (state.status !== "launched" && state.status !== "evidence-ready") {
    fail(`Bukti staging ditolak karena status run ${state.status}`);
  }
  requireActiveBrokerLease(state, nowDate, "Pengambilan bukti staging");
  assertBrokerHostLockHeld(config.stateRoot, request.runKey, config.hostLockTtlMs, nowDate, now);
  if (!state.receiverVm || !state.gpuRuntime) {
    fail("VM penerima atau runtime GPU belum tercatat pada state broker");
  }

  const assignment = verifyRunnerAssignmentEvidenceFile({
    stateRoot: config.stateRoot,
    runKey: request.runKey,
    signingKey: context.signingKey,
    expected: {
      runId: String(request.runId),
      runAttempt: String(request.runAttempt),
      mainSha: request.expectedMainSha,
      candidateSha: request.candidateSha,
    },
  });
  if (!assignment.ok || !assignment.payload) {
    fail(`Bukti penugasan runner tidak valid: ${assignment.errors.join("; ")}`);
  }
  const assignmentPayload = assignment.payload;
  if (
    assignmentPayload.runKey !== request.runKey ||
    assignmentPayload.repositoryId !== request.repositoryId ||
    assignmentPayload.repositoryFullName !== request.repository ||
    assignmentPayload.workflowPath !== config.workflowPath ||
    assignmentPayload.event !== request.event ||
    assignmentPayload.ref !== request.ref ||
    assignmentPayload.jobName !== config.stagingJobName ||
    assignmentPayload.jobId !== state.stagingJobId ||
    assignmentPayload.runnerId !== request.runnerId ||
    assignmentPayload.runnerName !== `gemastik-${request.runnerLabel}` ||
    assignmentPayload.runnerLabel !== request.runnerLabel ||
    assignmentPayload.receiverVmName !== state.receiverVm.vmName ||
    assignmentPayload.receiverVmId !== state.receiverVm.vmId ||
    assignmentPayload.gpuRuntimeName !== state.gpuRuntime.runtimeName
  ) {
    fail("Bukti penugasan runner tidak cocok dengan identitas provisioning broker");
  }

  const rawEvidence = await context.supervisor.collectStagingEvidence({
    config,
    state,
    request,
  });
  const expectation = stagingExpectation(request, state, assignmentPayload.assignmentDigest);
  validateStagingEvidence(rawEvidence, expectation);
  if (!isRecord(rawEvidence)) fail("Bukti staging tidak valid");
  const signed = signStagingEvidence(rawEvidence, context.signingKey);
  const evidenceDigest = stableDigest(signed);
  store.update(request.runKey, (current) => ({
    ...current,
    status: "evidence-ready",
    assignmentDigest: assignmentPayload.assignmentDigest,
    stagingEvidenceDigest: evidenceDigest,
    lease: refreshedLease(current, nowDate, config.leaseTtlMs),
    lastError: null,
  }));
  return signed;
}

function mergeInventoryResources(
  groups: readonly (readonly BrokerInventoryResource[])[],
): BrokerInventoryResource[] {
  const seen = new Set<string>();
  const merged: BrokerInventoryResource[] = [];
  for (const group of groups) {
    for (const entry of group) {
      const key = `${entry.kind}\u0000${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ kind: entry.kind, id: entry.id });
    }
  }
  return merged;
}

function parseResourceList(value: unknown, label: string): BrokerInventoryResource[] {
  if (!isUnknownArray(value)) fail(`${label} wajib berupa larik`);
  const result: BrokerInventoryResource[] = [];
  for (const entryRaw of value) {
    if (!isRecord(entryRaw)) fail(`${label} tidak valid`);
    const kind = entryRaw["kind"];
    const id = entryRaw["id"];
    if (typeof kind !== "string" || !kind || typeof id !== "string" || !id) {
      fail(`${label} tidak valid`);
    }
    result.push({ kind, id });
  }
  return result;
}

function normalizeCleanupResult(input: unknown): {
  ok: boolean;
  removed: BrokerInventoryResource[];
  discovered: BrokerInventoryResource[];
  residue: string[];
  protectedIntact: boolean;
} {
  if (!isRecord(input)) {
    return {
      ok: false,
      removed: [],
      discovered: [],
      residue: ["adapter-cleanup:hasil-tidak-valid"],
      protectedIntact: false,
    };
  }
  try {
    if (typeof input["ok"] !== "boolean" || typeof input["protectedIntact"] !== "boolean") {
      fail("status cleanup adapter tidak valid");
    }
    const removed = parseResourceList(input["removed"], "removed cleanup");
    const discovered = parseResourceList(input["discovered"], "discovered cleanup");
    const rawResidue = input["residue"];
    if (
      !isUnknownArray(rawResidue) ||
      rawResidue.some((entry: unknown) => typeof entry !== "string")
    ) {
      fail("residue cleanup tidak valid");
    }
    const residue = rawResidue.filter((entry): entry is string => typeof entry === "string");
    return {
      ok: input["ok"],
      removed,
      discovered,
      residue,
      protectedIntact: input["protectedIntact"],
    };
  } catch (error) {
    return {
      ok: false,
      removed: [],
      discovered: [],
      residue: [`adapter-cleanup:${safeErrorMessage(error)}`],
      protectedIntact: false,
    };
  }
}

function cleanupEvidenceMatchesRequest(
  evidence: BrokerCleanupEvidencePayload,
  request: FinalizeRequest,
): boolean {
  return (
    evidence.repository === request.repository &&
    evidence.repositoryId === request.repositoryId &&
    evidence.runId === String(request.runId) &&
    evidence.runAttempt === String(request.runAttempt) &&
    evidence.runKey === request.runKey &&
    evidence.sha === request.candidateSha &&
    evidence.expectedMainSha === request.expectedMainSha &&
    evidence.correlationId === request.correlationId &&
    evidence.mode === request.mode &&
    evidence.promotionEnabled === request.promotionEnabled &&
    evidence.jobId === request.jobId &&
    evidence.runnerId === request.runnerId &&
    evidence.runnerLabel === request.runnerLabel
  );
}

function readExistingCleanupEvidence(
  stateRoot: string,
  request: FinalizeRequest,
  signingKey: string,
): { evidence: BrokerCleanupEvidencePayload; hmac: string } | null {
  const file = brokerCleanupEvidenceFile(stateRoot, request.runKey);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch {
    return null;
  }
  try {
    if (!isRecord(raw) || typeof raw["hmac"] !== "string") return null;
    const verified = verifyBrokerCleanupEvidence(raw, signingKey);
    if (!cleanupEvidenceMatchesRequest(verified, request)) return null;
    return { evidence: verified, hmac: raw["hmac"] };
  } catch {
    return null;
  }
}

export async function finalizeBroker(
  request: FinalizeRequest,
  context: BrokerCommandContext,
): Promise<FinalizeResponse> {
  assertRequestMatchesConfig(request, context.config);
  const config = context.config;
  const now = nowOf(context);
  const nowDate = now();
  const store = stateStore(context);
  const existing = store.read(request.runKey);
  if (existing) requireStateBinding(existing, request);

  const releaseCacheLeases = (): void => {
    if (request.mode !== "warm" || config.cacheRoot === null) return;
    try {
      releaseOciBuildRunLeases(config.cacheRoot, request.runKey);
    } catch (error) {
      process.stderr.write(`Pelepasan lease cache OCI gagal: ${safeErrorMessage(error)}\n`);
    }
  };
  const existingEvidence = readExistingCleanupEvidence(
    config.stateRoot,
    request,
    context.signingKey,
  );
  if (existingEvidence) {
    const payload = existingEvidence.evidence;
    if (payload.ok) releaseCacheLeases();
    if (existing) {
      store.update(request.runKey, (current) => ({
        ...current,
        status: "cleaned",
        cleanupAttempts: payload.cleanupAttempt,
        lastCleanupAt: payload.cleanedAt,
        lastCleanupJobId: payload.jobId,
        resources: payload.inventoryManifest.resources.map((resource) => ({
          kind: resource.kind,
          id: resource.id,
          metadata: null,
          createdAt: payload.cleanedAt,
        })),
        lastError: null,
        lease: refreshedLease(current, nowDate, config.leaseTtlMs),
      }));
    }
    const quarantine = getHostQuarantine(config.stateRoot);
    if (quarantine && quarantine.runKey === request.runKey) {
      clearHostQuarantine(config.stateRoot);
    }
    withPreviewQueue(config, now, (queue) => {
      if (queue === null) return;
      queue.recordNightlyCleanupResult({
        repositoryId: request.repositoryId,
        runId: request.runId,
        runAttempt: request.runAttempt,
        ok: payload.ok,
        residue: payload.residue,
        now: nowDate,
      });
    });
    if (config.previewQueueRoot === null) {
      releaseBrokerHostLock(config.stateRoot, request.runKey);
    }
    return {
      exitCode: 0,
      evidence: { ...payload, hmac: existingEvidence.hmac },
    };
  }

  const hostLock = acquireOrResumeBrokerHostLock(
    config.stateRoot,
    request.runKey,
    config.hostLockTtlMs,
    nowDate,
    now,
    true,
  );
  let releaseLockOnExit = false;
  try {
    let cleanupResult: BrokerSupervisorCleanupResultLike;
    try {
      let rawResult: unknown;
      try {
        rawResult = await context.supervisor.cleanup({
          config,
          request,
          state: existing,
          protectedPaths: [...config.protectedPaths],
        });
      } catch (error) {
        rawResult = {
          ok: false,
          removed: [],
          discovered: [],
          residue: [`cleanup-gagal:${safeErrorMessage(error)}`],
          protectedIntact: false,
        };
      }
      cleanupResult = normalizeCleanupResult(rawResult);
    } catch (error) {
      releaseHostLock(hostLock);
      throw error;
    }

    const residue = [...cleanupResult.residue];
    if (!cleanupResult.protectedIntact) {
      if (!residue.includes("protected-path:berubah")) residue.push("protected-path:berubah");
    }
    const ok = cleanupResult.ok && cleanupResult.protectedIntact && residue.length === 0;
    const removed = cleanupResult.removed;
    const resources = mergeInventoryResources([
      existing
        ? existing.resources.map((resource) => ({ kind: resource.kind, id: resource.id }))
        : [],
      cleanupResult.discovered,
      removed,
      existing?.receiverVm ? [{ kind: "vm", id: existing.receiverVm.vmName }] : [],
      existing?.gpuRuntime ? [{ kind: "gpuRuntime", id: existing.gpuRuntime.runtimeName }] : [],
      [
        { kind: "runner", id: String(request.runnerId) },
        { kind: "directory", id: path.join(config.workRoot, request.runKey) },
      ],
    ]);
    const manifest = createBrokerInventoryManifest(resources);
    const cleanupAttempt = existing ? existing.cleanupAttempts + 1 : 1;
    const payload: BrokerCleanupEvidencePayload = {
      schemaVersion: 1,
      runId: String(request.runId),
      runAttempt: String(request.runAttempt),
      runKey: request.runKey,
      sha: request.candidateSha,
      repository: request.repository,
      repositoryId: request.repositoryId,
      expectedMainSha: request.expectedMainSha,
      correlationId: request.correlationId,
      mode: request.mode,
      promotionEnabled: request.promotionEnabled,
      jobId: request.jobId,
      runnerId: request.runnerId,
      runnerLabel: request.runnerLabel,
      cleanupAttempt,
      cleanedAt: nowDate.toISOString(),
      ok,
      residue: [...new Set(residue)],
      protectedIntact: cleanupResult.protectedIntact,
      inventoryDigest: manifest.digest,
      removedCount: removed.length,
      inventoryManifest: manifest,
    };
    const evidence = signBrokerCleanupEvidence(payload, context.signingKey);
    const evidenceFile = brokerCleanupEvidenceFile(config.stateRoot, request.runKey);
    atomicWriteJson(evidenceFile, evidence, 0o600);
    if (ok) releaseCacheLeases();

    if (existing) {
      store.update(request.runKey, (current) => ({
        ...current,
        status: ok ? "cleaned" : "failed",
        cleanupAttempts: cleanupAttempt,
        lastCleanupAt: payload.cleanedAt,
        lastCleanupJobId: request.jobId,
        resources: resources.map((resource) => ({
          kind: resource.kind,
          id: resource.id,
          metadata: null,
          createdAt: payload.cleanedAt,
        })),
        lastError: ok ? null : payload.residue.join("; "),
        lease: refreshedLease(current, nowDate, config.leaseTtlMs),
      }));
    }

    const identity = validateRunIdentity(String(request.runId), String(request.runAttempt));
    if (ok) {
      const quarantine = getHostQuarantine(config.stateRoot);
      if (quarantine && quarantine.runKey === request.runKey) {
        clearHostQuarantine(config.stateRoot);
      }
    } else {
      quarantineHost({
        stateRoot: config.stateRoot,
        identity,
        sha: request.candidateSha,
        reason: "Cleanup broker gagal atau menyisakan residu",
        residue: payload.residue,
        now,
      });
    }
    withPreviewQueue(config, now, (queue) => {
      if (queue === null) return;
      queue.recordNightlyCleanupResult({
        repositoryId: request.repositoryId,
        runId: request.runId,
        runAttempt: request.runAttempt,
        ok,
        residue: payload.residue,
        now: nowDate,
      });
    });
    releaseLockOnExit = ok && config.previewQueueRoot === null;
    return { exitCode: ok ? 0 : 1, evidence };
  } finally {
    if (releaseLockOnExit) {
      releaseHostLock(hostLock);
      releaseBrokerHostLock(config.stateRoot, request.runKey);
    }
  }
}

interface BrokerSupervisorCleanupResultLike {
  ok: boolean;
  removed: BrokerInventoryResource[];
  discovered: BrokerInventoryResource[];
  residue: string[];
  protectedIntact: boolean;
}
