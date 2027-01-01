import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { WorkerProcessHandle, WorkerSpawn } from "./host-adapter.ts";
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  verifyRunnerAssignmentEvidenceFile,
  writeRunnerAssignmentEvidence,
  writeRunnerProvisioningRecord,
} from "./assignment.ts";
import type { RunnerProvisioningPayload } from "./assignment.ts";
import { isBrokerLauncherAdapter, isBrokerSupervisorAdapter } from "./broker-adapters.ts";
import type { BrokerSupervisorCleanupResult } from "./broker-adapters.ts";
import { validateBrokerConfig } from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import { validateStagingEvidence } from "./broker-evidence.ts";
import type { StagingEvidenceExpectation } from "./broker-evidence.ts";
import { parseBrokerRequestText } from "./broker-request.ts";
import type {
  FinalizeRequest,
  ProvisionRequest,
  StagingEvidenceRequest,
} from "./broker-request.ts";
import { BrokerStateStore, acquireBrokerHostLock, brokerOwner } from "./broker-state.ts";
import type { BrokerRunState } from "./broker-state.ts";
import { createBrokerAdapter } from "./host-adapter.ts";
import type { HostAdapterDependencies } from "./host-adapter.ts";
import {
  hostWorkerPaths,
  prepareRootlessRuntimeAccess,
  readHostWorkerResultFile,
  resolveVerifierToken,
  runHostWorker,
} from "./host-worker.ts";
import type { HostWorkerDependencies, HostWorkerResult } from "./host-worker.ts";
import { buildGpuRuntimeSpec, buildJitReceiverVmSpec } from "./isolation.ts";
import type { ReceiverVmHandle } from "./isolation.ts";
import {
  createRunInventory,
  loadRunInventory,
  prepareRunDirectories,
  runLockFile,
} from "./runtime.ts";
import type { CleanupAdapter, RunInventory } from "./runtime.ts";
import { atomicWriteJson, isRecord, stableDigest } from "./util.ts";

const SHA_MAIN = "a".repeat(40);
const SHA_CANDIDATE = "b".repeat(40);
const IMAGE_DIGEST = `sha256:${"c".repeat(64)}`;
const MODEL_DIGEST = `sha256:${"d".repeat(64)}`;
const ASSIGNMENT_DIGEST = "e".repeat(64);
const REPOSITORY = "gemastik2026/gemastik";
const REPOSITORY_ID = 1279226035;
const RUN_ID = 1001;
const RUN_ATTEMPT = 1;
const STAGING_JOB_ID = 5001;
const CLEANUP_JOB_ID = 6002;
const RUNNER_ID = 77;
const RUN_KEY = `${String(RUN_ID)}-${String(RUN_ATTEMPT)}`;
const RUNNER_NONCE = `run-${String(RUN_ID)}-${String(RUN_ATTEMPT)}`;
const RUNNER_LABEL = `gemastik-ephemeral-${RUN_KEY}-${RUNNER_NONCE}`;
const CORRELATION_ID = "corr-1001-1";
const SIGNING_KEY = "kunci-penandatangan-broker-uji";
const NOW = new Date("2026-01-01T00:00:00Z");
const EXPECTED_ASSIGNMENT_DIGEST = stableDigest({
  repositoryId: REPOSITORY_ID,
  repositoryFullName: REPOSITORY,
  workflowPath: ".github/workflows/nightly.yml",
  event: "schedule",
  ref: "refs/heads/main",
  mainSha: SHA_MAIN,
  candidateSha: SHA_CANDIDATE,
  runId: String(RUN_ID),
  runAttempt: String(RUN_ATTEMPT),
  jobId: STAGING_JOB_ID,
  jobName: "staging",
  runnerId: RUNNER_ID,
  runnerName: `gemastik-${RUNNER_LABEL}`,
  runnerLabel: RUNNER_LABEL,
  labels: ["self-hosted", "linux", "x64", RUNNER_LABEL].sort(),
});
const VM_SPEC = buildJitReceiverVmSpec({
  runId: String(RUN_ID),
  runAttempt: String(RUN_ATTEMPT),
  nonce: RUNNER_NONCE,
});
const GPU_RUNTIME_SPEC = buildGpuRuntimeSpec({
  runId: String(RUN_ID),
  runAttempt: String(RUN_ATTEMPT),
  gpuDevices: ["1"],
  nonce: "gpu-nonce-1234",
});

function withTemp<T>(prefix: string, callback: (root: string) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  return Promise.resolve()
    .then(() => callback(root))
    .finally(() => {
      rmSync(root, { recursive: true, force: true });
    });
}

function writeSecretFile(file: string, content: string): void {
  writeFileSync(file, content, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

function launcherConfigRecord(root: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    workRoot: path.join(root, "launcher"),
    guestImagePath: path.join(root, "guest.qcow2"),
    guestImageSha256: "1".repeat(64),
    qemuSystemPath: path.join(root, "qemu-system-x86_64"),
    qemuSystemSha256: "2".repeat(64),
    qemuImgPath: path.join(root, "qemu-img"),
    qemuImgSha256: "3".repeat(64),
    kvmDevicePath: path.join(root, "kvm"),
    egressAllowlistPath: path.join(root, "egress-allowlist.json"),
    egressMetaCachePath: path.join(root, "github-meta-cache.json"),
    resultRelaySocket: path.join(root, "result.sock"),
    jitSocketRoot: path.join(root, "jit-sockets"),
    cgroupRoot: path.join(root, "cgroup"),
    memoryMaxBytes: 512 * 1024 * 1024,
    pidsMax: 128,
    cpuQuotaMicros: 100_000,
    cpuPeriodMicros: 100_000,
    memoryMiB: 256,
    smp: 2,
    jitDeliveryTimeoutMs: 500,
    terminateTimeoutMs: 100,
  };
}

function makeConfig(root: string, overrides: Record<string, unknown> = {}): BrokerConfig {
  mkdirSync(path.join(root, "controller"), { recursive: true });
  mkdirSync(path.join(root, "protected"), { recursive: true });
  return validateBrokerConfig({
    schemaVersion: 1,
    target: { repository: REPOSITORY, repositoryId: REPOSITORY_ID },
    stateRoot: path.join(root, "state"),
    workRoot: path.join(root, "runs"),
    controllerRoot: path.join(root, "controller"),
    adapterModule: path.join(root, "adapter.mjs"),
    workflowPath: ".github/workflows/nightly.yml",
    gpuDevices: ["1"],
    signingKeyEnv: "BROKER_SIGNING_KEY",
    leaseTtlMs: 60 * 60 * 1000,
    hostLockTtlMs: 60 * 60 * 1000,
    assignmentTimeoutMs: 60_000,
    protectedPaths: [path.join(root, "protected")],
    ...overrides,
  });
}

function writeLauncherConfig(config: BrokerConfig, root: string): void {
  mkdirSync(config.stateRoot, { recursive: true });
  writeFileSync(
    path.join(config.stateRoot, "receiver-launcher.json"),
    `${JSON.stringify(launcherConfigRecord(root), null, 2)}\n`,
    "utf8",
  );
}

function baseRequestFields(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    workflowRef: `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/main`,
    event: "schedule",
    ref: "refs/heads/main",
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    runKey: RUN_KEY,
    runnerId: RUNNER_ID,
    runnerLabel: RUNNER_LABEL,
    candidateSha: SHA_CANDIDATE,
    expectedMainSha: SHA_MAIN,
    correlationId: CORRELATION_ID,
    mode: "warm",
    promotionEnabled: false,
  };
}

function parseProvision(overrides: Record<string, unknown> = {}): ProvisionRequest {
  return parseBrokerRequestText(
    JSON.stringify({
      ...baseRequestFields(),
      action: "provision",
      headRepository: { id: REPOSITORY_ID, fullName: REPOSITORY },
      jobId: STAGING_JOB_ID,
      ...overrides,
    }),
    "provision",
  );
}

function parseEvidence(overrides: Record<string, unknown> = {}): StagingEvidenceRequest {
  return parseBrokerRequestText(
    JSON.stringify({
      ...baseRequestFields(),
      action: "staging-evidence",
      jobId: STAGING_JOB_ID,
      ...overrides,
    }),
    "staging-evidence",
  );
}

function parseFinalize(overrides: Record<string, unknown> = {}): FinalizeRequest {
  return parseBrokerRequestText(
    JSON.stringify({
      ...baseRequestFields(),
      action: "finalize",
      jobId: CLEANUP_JOB_ID,
      stagingJobId: STAGING_JOB_ID,
      ...overrides,
    }),
    "finalize",
  );
}

function makeState(overrides: Partial<BrokerRunState> = {}): BrokerRunState {
  const timestamp = NOW.toISOString();
  return {
    schemaVersion: 1,
    bindingDigest: "f".repeat(64),
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: String(RUN_ID),
    runAttempt: String(RUN_ATTEMPT),
    runKey: RUN_KEY,
    stagingJobId: STAGING_JOB_ID,
    runnerId: RUNNER_ID,
    runnerLabel: RUNNER_LABEL,
    candidateSha: SHA_CANDIDATE,
    expectedMainSha: SHA_MAIN,
    correlationId: CORRELATION_ID,
    mode: "warm",
    promotionEnabled: false,
    status: "launched",
    lease: {
      owner: brokerOwner(RUN_KEY),
      pid: process.pid,
      acquiredAt: timestamp,
      heartbeatAt: timestamp,
      expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000).toISOString(),
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    receiverVm: {
      vmName: VM_SPEC.vmName,
      vmId: `qemu:${VM_SPEC.vmName}`,
      nonce: RUNNER_NONCE,
      runnerLabel: RUNNER_LABEL,
    },
    gpuRuntime: {
      runtimeName: GPU_RUNTIME_SPEC.runtimeName,
      nonce: GPU_RUNTIME_SPEC.nonce,
    },
    supervisorHandle: "host-worker:1001-1:1",
    resources: [
      {
        kind: "vm",
        id: VM_SPEC.vmName,
        metadata: {
          vmId: `qemu:${VM_SPEC.vmName}`,
          runnerLabel: RUNNER_LABEL,
          nonce: RUNNER_NONCE,
        },
        createdAt: timestamp,
      },
    ],
    cleanupAttempts: 0,
    lastCleanupAt: null,
    lastCleanupJobId: null,
    assignmentDigest: null,
    stagingEvidenceDigest: null,
    jitConfigDigest: null,
    lastError: null,
    ...overrides,
  };
}

function makeProvisioningRecord(
  config: BrokerConfig,
  state: BrokerRunState,
): RunnerProvisioningPayload {
  return {
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    repositoryFullName: state.repository,
    workflowPath: config.workflowPath,
    event: "schedule",
    ref: "refs/heads/main",
    mainSha: state.expectedMainSha,
    candidateSha: state.candidateSha,
    runId: state.runId,
    runAttempt: state.runAttempt,
    runKey: state.runKey,
    jobName: config.stagingJobName,
    runnerId: state.runnerId,
    runnerName: `gemastik-${state.runnerLabel}`,
    runnerLabel: state.runnerLabel,
    labels: ["self-hosted", "linux", "x64", state.runnerLabel],
    receiverVmName: state.receiverVm?.vmName ?? "",
    receiverVmId: state.receiverVm?.vmId ?? "",
    correlationId: state.correlationId,
    createdAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000).toISOString(),
  };
}

function stagingEvidenceFixture(
  state: BrokerRunState,
  assignmentDigest: string,
  checks: Array<Record<string, unknown>> = [
    { name: "platform-admin-mcp-discovery-publish", status: "success", durationMs: 10 },
  ],
): Record<string, unknown> {
  return {
    kind: "staging-evidence",
    version: 1,
    candidateSha: SHA_CANDIDATE,
    expectedMainSha: SHA_MAIN,
    correlationId: CORRELATION_ID,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: String(RUN_ID),
    runAttempt: String(RUN_ATTEMPT),
    mode: "warm",
    build: {
      expectedTargets: ["systems/platform/api/Dockerfile#final"],
      actual: [
        {
          target: "systems/platform/api/Dockerfile#final",
          digest: IMAGE_DIGEST,
          platform: "linux/amd64",
          inspected: true,
          trivyPassed: true,
          runningImageDigest: IMAGE_DIGEST,
        },
      ],
    },
    models: [{ name: "ollama:test", digest: MODEL_DIGEST }],
    ollama: {
      mode: "host",
      baseUrl: "http://host.docker.internal:11434",
      tagsUrl: "http://127.0.0.1:11434/api/tags",
      serverVersion: "0.32.13",
      containerProbe: {
        reachable: true,
        version: "0.32.13",
        modelCount: 2,
        embeddingDimensions: 1024,
        chatResponded: true,
      },
      inferenceVerified: true,
      embeddingVerified: true,
      models: [
        {
          name: "gemma4:26b",
          expectedDigest: MODEL_DIGEST.replace(/^sha256:/, ""),
          actualDigest: MODEL_DIGEST.replace(/^sha256:/, ""),
          expectedSize: 18731025629,
          actualSize: 18731025629,
          matched: true,
        },
      ],
    },
    checks,
    assignmentDigest,
    execution: {
      runtime: "supervisor-gpu-runtime",
      receiverVm: state.receiverVm?.vmName ?? "",
      gpuRuntime: state.gpuRuntime?.runtimeName ?? "",
      runnerVmSeparated: true,
    },
    imageIdentityVerified: true,
    sanitized: true,
    generatedAt: NOW.toISOString(),
  };
}

function evidenceExpectation(
  state: BrokerRunState,
  assignmentDigest: string,
): StagingEvidenceExpectation {
  return {
    repository: state.repository,
    repositoryId: state.repositoryId,
    runId: state.runId,
    runAttempt: state.runAttempt,
    runKey: state.runKey,
    candidateSha: state.candidateSha,
    expectedMainSha: state.expectedMainSha,
    correlationId: state.correlationId,
    mode: state.mode,
    assignmentDigest,
    receiverVmName: state.receiverVm?.vmName ?? "",
    gpuRuntimeName: state.gpuRuntime?.runtimeName ?? "",
    expectedStagingJobId: state.stagingJobId,
    runnerId: state.runnerId,
    runnerLabel: state.runnerLabel,
  };
}

function writeAssignmentEvidence(
  config: BrokerConfig,
  state: BrokerRunState,
  assignmentDigest = ASSIGNMENT_DIGEST,
): void {
  writeRunnerAssignmentEvidence({
    stateRoot: config.stateRoot,
    signingKey: SIGNING_KEY,
    payload: {
      schemaVersion: 1,
      runId: state.runId,
      runAttempt: state.runAttempt,
      runKey: state.runKey,
      mainSha: state.expectedMainSha,
      candidateSha: state.candidateSha,
      repositoryId: state.repositoryId,
      repositoryFullName: state.repository,
      workflowPath: config.workflowPath,
      event: "schedule",
      ref: "refs/heads/main",
      jobName: config.stagingJobName,
      jobId: state.stagingJobId,
      runnerId: state.runnerId,
      runnerName: `gemastik-${state.runnerLabel}`,
      runnerLabel: state.runnerLabel,
      receiverVmName: state.receiverVm?.vmName ?? "",
      receiverVmId: state.receiverVm?.vmId ?? "",
      gpuRuntimeName: state.gpuRuntime?.runtimeName ?? "",
      assignmentDigest,
      ok: true,
      verifiedAt: NOW.toISOString(),
    },
  });
}

function fakeAssignmentFetch(
  options: {
    runnerName?: string;
    jobStatus?: string;
    runStatus?: string;
    headSha?: string;
  } = {},
): typeof fetch {
  const run = {
    id: RUN_ID,
    run_attempt: RUN_ATTEMPT,
    status: options.runStatus ?? "in_progress",
    repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    head_repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    path: ".github/workflows/nightly.yml",
    event: "schedule",
    head_branch: "main",
    head_sha: options.headSha ?? SHA_MAIN,
    display_title: CORRELATION_ID,
    name: `nightly ${CORRELATION_ID}`,
  };
  const job = {
    id: STAGING_JOB_ID,
    run_id: RUN_ID,
    run_attempt: RUN_ATTEMPT,
    name: "staging",
    status: options.jobStatus ?? "in_progress",
    conclusion: null,
    runner_id: RUNNER_ID,
    runner_name: options.runnerName ?? `gemastik-${RUNNER_LABEL}`,
    head_sha: options.headSha ?? SHA_MAIN,
    labels: ["self-hosted", "linux", "x64", RUNNER_LABEL],
  };
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    if (!headers.get("authorization")?.startsWith("Bearer ")) {
      return Promise.resolve(new Response("unauthorized", { status: 401 }));
    }
    if (url.endsWith(`/repos/${REPOSITORY}/actions/runs/${String(RUN_ID)}/attempts/1`)) {
      return Promise.resolve(new Response(JSON.stringify(run), { status: 200 }));
    }
    if (url.includes(`/repos/${REPOSITORY}/actions/runs/${String(RUN_ID)}/attempts/1/jobs?`)) {
      return Promise.resolve(
        new Response(JSON.stringify({ total_count: 1, jobs: [job] }), { status: 200 }),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
}

function fakeChild(pid = 4321): {
  child: WorkerProcessHandle;
  unrefCalled: () => boolean;
} {
  let unrefCount = 0;
  const child: WorkerProcessHandle = {
    pid,
    once() {
      return child;
    },
    unref() {
      unrefCount += 1;
    },
  };
  return {
    child,
    unrefCalled: () => unrefCount > 0,
  };
}

function fakeCleanupAdapter(overrides: Partial<CleanupAdapter> = {}): CleanupAdapter {
  const removed: Array<string> = [];
  const base: CleanupAdapter = {
    removeComposeProject(name) {
      removed.push(`composeProject:${name}`);
      return true;
    },
    removeContainer(name) {
      removed.push(`container:${name}`);
      return true;
    },
    removeBuilder(name) {
      removed.push(`builder:${name}`);
      return true;
    },
    removeImage(name) {
      removed.push(`image:${name}`);
      return true;
    },
    removeNetwork(name) {
      removed.push(`network:${name}`);
      return true;
    },
    removeVolume(name) {
      removed.push(`volume:${name}`);
      return true;
    },
    removeJitRunner: () => false,
    removeVm: () => false,
    resourceExists: () => false,
    listRunResources: () => [],
    ...overrides,
  };
  return base;
}

function createAdapter(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
  dependencies: HostAdapterDependencies,
): ReturnType<typeof createBrokerAdapter> {
  return createBrokerAdapter({ config, env, dependencies });
}

void test("Pabrik adapter memuat konfigurasi launcher dari env dan menjalankan destroy lintas proses", async () => {
  await withTemp("host-adapter-launcher-", async (root) => {
    const config = makeConfig(root);
    mkdirSync(config.stateRoot, { recursive: true });
    const customConfigPath = path.join(root, "launcher-custom.json");
    writeFileSync(
      customConfigPath,
      `${JSON.stringify(launcherConfigRecord(root), null, 2)}\n`,
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      BROKER_SIGNING_KEY: SIGNING_KEY,
      GEMASTIK_RECEIVER_LAUNCHER_CONFIG: customConfigPath,
    };
    const adapters = createBrokerAdapter({ config, env });
    assert.equal(isBrokerLauncherAdapter(adapters.launcher), true);
    assert.equal(isBrokerSupervisorAdapter(adapters.supervisor), true);
    const handle: ReceiverVmHandle = {
      vmName: VM_SPEC.vmName,
      vmId: `qemu:${VM_SPEC.vmName}`,
      runnerLabel: RUNNER_LABEL,
      nonce: RUNNER_NONCE,
    };
    const missing = await adapters.launcher.destroy(handle, RUN_KEY);
    assert.deepEqual(missing, { ok: true, errors: [] });
    const wrongRun = await adapters.launcher.destroy(handle, "9999-1");
    assert.equal(wrongRun.ok, false);
    assert.match(wrongRun.errors.join("; "), /bukan milik runKey|runKey/i);
    assert.throws(() =>
      createBrokerAdapter({
        config: makeConfig(path.join(root, "missing")),
        env: { BROKER_SIGNING_KEY: SIGNING_KEY },
      }),
    );
  });
});

void test("Preflight menolak karantina, disk kurang, GPU sibuk, docker non-rootless, dan path produksi hilang", async () => {
  await withTemp("host-adapter-preflight-", async (root) => {
    const config = makeConfig(root);
    writeLauncherConfig(config, root);
    const fakeDocker: HostAdapterDependencies["commandRunner"] = {
      run() {
        return { status: 0, stdout: "name=seccomp\nname=rootless\n", stderr: "" };
      },
    };
    const okDeps: HostAdapterDependencies = {
      diskProbe: () => ({
        freeBytes: 500 * 1024 ** 3,
        totalBytes: 1_000 * 1024 ** 3,
        path: config.modelStorageRoot ?? "/mnt/model-storage",
      }),
      gpuProbe: () => "1, GPU-bbbb, NVIDIA GeForce RTX, 24576, 0, 24576",
      commandRunner: fakeDocker,
      now: () => NOW,
    };
    const env: NodeJS.ProcessEnv = { BROKER_SIGNING_KEY: SIGNING_KEY };
    const adapters = createAdapter(config, env, okDeps);
    const ok = await adapters.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.deepEqual(ok, { ok: true, errors: [] });

    const lowDisk = createAdapter(config, env, {
      ...okDeps,
      diskProbe: () => ({ freeBytes: 1024, totalBytes: 2048, path: config.stateRoot }),
    });
    const diskResult = await lowDisk.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(diskResult.ok, false);
    assert.ok(diskResult.errors.length > 0);

    const busyGpu = createAdapter(config, env, {
      ...okDeps,
      gpuProbe: () => "1, GPU-bbbb, NVIDIA GeForce RTX, 24576, 24576, 10",
      gpuWaitTimeoutMs: 0,
    });
    const gpuResult = await busyGpu.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(gpuResult.ok, false);
    assert.ok(gpuResult.errors.some((entry) => /GPU/i.test(entry)));

    let gpuProbeCount = 0;
    let gpuClock = 0;
    const recoveringGpu = createAdapter(config, env, {
      ...okDeps,
      gpuProbe: () => {
        gpuProbeCount += 1;
        return gpuProbeCount === 1
          ? "1, GPU-bbbb, NVIDIA GeForce RTX, 24576, 24576, 10"
          : "1, GPU-bbbb, NVIDIA GeForce RTX, 24576, 0, 24576";
      },
      gpuWaitTimeoutMs: 60_000,
      gpuPollIntervalMs: 1_000,
      gpuSleep: (milliseconds) => {
        gpuClock += milliseconds;
      },
      gpuNow: () => gpuClock,
    });
    const recoveringResult = await recoveringGpu.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.deepEqual(recoveringResult, { ok: true, errors: [] });
    assert.equal(gpuProbeCount, 2);

    const noGpu = createAdapter(config, env, { ...okDeps, gpuProbe: () => "" });
    const noGpuResult = await noGpu.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(noGpuResult.ok, false);
    assert.ok(noGpuResult.errors.some((entry) => /GPU/i.test(entry)));

    const nonRootless = createAdapter(config, env, {
      ...okDeps,
      commandRunner: {
        run() {
          return { status: 0, stdout: "name=seccomp\n", stderr: "" };
        },
      },
    });
    const rootlessResult = await nonRootless.supervisor.preflight({
      config,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(rootlessResult.ok, false);
    assert.ok(rootlessResult.errors.some((entry) => /rootless/i.test(entry)));

    const missingProtectedConfig = makeConfig(path.join(root, "protected-missing"), {
      protectedPaths: [path.join(root, "tidak-ada")],
    });
    writeLauncherConfig(missingProtectedConfig, path.join(root, "protected-missing"));
    const missingProtected = createAdapter(missingProtectedConfig, env, okDeps);
    const protectedResult = await missingProtected.supervisor.preflight({
      config: missingProtectedConfig,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(protectedResult.ok, false);
    assert.ok(protectedResult.errors.some((entry) => /terlindungi/i.test(entry)));

    const quarantinedConfig = makeConfig(path.join(root, "quarantine"));
    writeLauncherConfig(quarantinedConfig, path.join(root, "quarantine"));
    mkdirSync(quarantinedConfig.stateRoot, { recursive: true });
    writeFileSync(
      path.join(quarantinedConfig.stateRoot, "host-quarantine.json"),
      JSON.stringify({
        schemaVersion: 1,
        quarantinedAt: NOW.toISOString(),
        runId: String(RUN_ID),
        runAttempt: String(RUN_ATTEMPT),
        runKey: RUN_KEY,
        sha: SHA_CANDIDATE,
        reason: "residu uji",
        residue: ["container:x"],
      }),
      "utf8",
    );
    const quarantined = createAdapter(quarantinedConfig, env, okDeps);
    const quarantineResult = await quarantined.supervisor.preflight({
      config: quarantinedConfig,
      request: parseProvision(),
      now: NOW,
    });
    assert.equal(quarantineResult.ok, false);
    assert.ok(quarantineResult.errors.some((entry) => /karantina/i.test(entry)));
    assert.ok(quarantineResult.errors.length > 0);
  });
});

void test("Dispatch menjalankan worker terpisah dengan argumen dan environment minimal", async () => {
  await withTemp("host-adapter-dispatch-", async (root) => {
    const config = makeConfig(root);
    writeLauncherConfig(config, root);
    const state = makeState();
    const provisioningRecord = makeProvisioningRecord(config, state);
    const brokerConfigPath = path.join(root, "broker.json");
    writeFileSync(brokerConfigPath, JSON.stringify(config), "utf8");
    const tokenFile = path.join(root, "verifier-token");
    writeSecretFile(tokenFile, "token-rahasia-verifier");
    const env: NodeJS.ProcessEnv = {
      PATH: "C:\\Windows\\System32",
      GEMASTIK_BROKER_CONFIG: brokerConfigPath,
      BROKER_SIGNING_KEY: SIGNING_KEY,
      PUBLIC_VERIFIER_TOKEN_FILE: tokenFile,
      STAGING_OLLAMA_HOST_IP: "192.0.2.10",
      DOCKER_HOST: "unix:///run/user/1000/docker.sock",
      LEAK_ME: "tidak-boleh-dibawa",
    };
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: {
        detached?: boolean | undefined;
        shell?: boolean | undefined;
        env?: NodeJS.ProcessEnv | undefined;
        stdio?: unknown;
      };
    }> = [];
    const faked = fakeChild(9876);
    const spawnImpl: WorkerSpawn = (command, args, options) => {
      calls.push({ command, args, options });
      return faked.child;
    };
    const adapters = createAdapter(config, env, { spawnImpl });
    const handle = await adapters.supervisor.dispatch({
      config,
      state,
      receiverVm: VM_SPEC,
      gpuRuntime: GPU_RUNTIME_SPEC,
      provisioning: {
        ...provisioningRecord,
        hmac: "0".repeat(64),
      },
    });
    assert.equal(typeof handle.handle, "string");
    assert.match(handle.handle, /host-worker:1001-1:/);
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.command, process.execPath);
    assert.equal(call.options.detached, true);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.stdio instanceof Array, true);
    assert.equal(call.args.includes("--run-key"), true);
    assert.equal(call.args.includes(RUN_KEY), true);
    assert.equal(call.args.includes("--state-root"), true);
    assert.equal(call.args.includes(config.stateRoot), true);
    assert.equal(
      call.args.some((arg) => arg.endsWith("host-worker.ts")),
      true,
    );
    assert.equal(call.args.join(" ").includes(SIGNING_KEY), false);
    assert.equal(call.args.join(" ").includes("token-rahasia-verifier"), false);
    const callEnv = call.options.env ?? {};
    assert.equal(callEnv["GEMASTIK_BROKER_CONFIG"], brokerConfigPath);
    assert.equal(callEnv["BROKER_SIGNING_KEY"], SIGNING_KEY);
    assert.equal(callEnv["PUBLIC_VERIFIER_TOKEN_FILE"], tokenFile);
    assert.equal(callEnv["STAGING_OLLAMA_HOST_IP"], "192.0.2.10");
    assert.equal(callEnv["DOCKER_HOST"], "unix:///run/user/1000/docker.sock");
    assert.equal(callEnv["LEAK_ME"], undefined);
    assert.equal(faked.unrefCalled(), true);
    const logFile = hostWorkerPaths(config.stateRoot, RUN_KEY).workerLogFile;
    assert.equal(existsSync(logFile), true);
    const logText = readFileSync(logFile, "utf8");
    assert.match(logText, /1001-1/);
    assert.equal(logText.includes(SIGNING_KEY), false);
    assert.equal(logText.includes("token-rahasia-verifier"), false);
  });
});

interface SuccessHarness {
  root: string;
  config: BrokerConfig;
  state: BrokerRunState;
  env: NodeJS.ProcessEnv;
  logs: string[];
  suiteOptions: unknown[];
  materializeCalls: number;
  provisionCalls: number;
  preparedRunRoot: string;
}

async function setupWorkerSuccess(
  root: string,
  options: { tokenFile?: boolean; suiteFailure?: boolean; assignmentFetch?: typeof fetch } = {},
): Promise<SuccessHarness> {
  const config = makeConfig(root, {
    cacheRoot: null,
    modelStorageRoot: path.join(root, "model-storage"),
  });
  writeLauncherConfig(config, root);
  const state = makeState();
  const store = new BrokerStateStore(config.stateRoot, () => NOW);
  store.create(state);
  writeRunnerProvisioningRecord({
    stateRoot: config.stateRoot,
    record: makeProvisioningRecord(config, state),
    signingKey: SIGNING_KEY,
    now: () => NOW,
  });
  const tokenFile = path.join(root, "verifier-token");
  if (options.tokenFile === true) {
    writeSecretFile(tokenFile, "token-rahasia-verifier");
  }
  const logs: string[] = [];
  const suiteOptions: unknown[] = [];
  let materializeCalls = 0;
  let provisionCalls = 0;
  const deps: HostWorkerDependencies = {
    now: () => NOW,
    logger: (line) => {
      logs.push(line);
    },
    sleep: () => Promise.resolve(),
    resolveHostIp: () => Promise.resolve("192.0.2.10"),
    fetchImpl: options.assignmentFetch ?? fakeAssignmentFetch(),
    ...(options.tokenFile === true
      ? {}
      : { getGitHubToken: () => Promise.resolve("token-rahasia-verifier") }),
    materializeCandidate: (input) => {
      materializeCalls += 1;
      assert.equal(input.token, "token-rahasia-verifier");
      mkdirSync(path.join(input.targetDir, "systems", "ai-plane"), { recursive: true });
      writeFileSync(path.join(input.targetDir, "kandidat.txt"), "isi kandidat\n", "utf8");
      writeFileSync(
        path.join(input.targetDir, "compose.yml"),
        "services:\n  dummy:\n    image: example:1\n",
        "utf8",
      );
      writeFileSync(
        path.join(input.targetDir, "systems", "ai-plane", "compose.yml"),
        "services:\n  ai-dummy:\n    image: example:2\n",
        "utf8",
      );
    },
    provisionPreparedRun: (started) => {
      provisionCalls += 1;
      return {
        ...started,
        inventory: { ...started.inventory, status: "ready" },
      };
    },
    runTrustedStagingSuite: (suiteInput) => {
      suiteOptions.push(suiteInput);
      if (options.suiteFailure === true) {
        return {
          checks: [{ name: "suite", result: "failure" }],
          error: "suite gagal uji",
        };
      }
      const raw = stagingEvidenceFixture(state, suiteInput.identity.assignmentDigest);
      writeFileSync(suiteInput.outputFile, `${JSON.stringify(raw, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      return { checks: [{ name: "platform-admin-mcp-discovery-publish", result: "success" }] };
    },
  };
  const env: NodeJS.ProcessEnv = {
    BROKER_SIGNING_KEY: SIGNING_KEY,
    ...(options.tokenFile === true ? { PUBLIC_VERIFIER_TOKEN_FILE: tokenFile } : {}),
  };
  const result = await runHostWorker({
    config,
    signingKey: SIGNING_KEY,
    env,
    runKey: RUN_KEY,
    stateRoot: config.stateRoot,
    dependencies: deps,
  });
  assert.ok(result, "worker harus menghasilkan hasil");
  return {
    root,
    config,
    state,
    env,
    logs,
    suiteOptions,
    materializeCalls,
    provisionCalls,
    preparedRunRoot: path.join(config.workRoot, RUN_KEY),
  };
}

void test("Worker sukses memverifikasi penugasan, menjalankan suite, dan menulis bukti serta hasil secara atomik", async () => {
  await withTemp("host-worker-success-", async (root) => {
    const setup = await setupWorkerSuccess(root);
    const paths = hostWorkerPaths(setup.config.stateRoot, RUN_KEY);
    const result = readHostWorkerResultFile(setup.config.stateRoot, RUN_KEY);
    assert.ok(result);
    assert.equal(result.result, "success");
    assert.equal(result.status, "success");
    assert.equal(result.jobId, STAGING_JOB_ID);
    assert.equal(result.candidateSha, SHA_CANDIDATE);
    assert.equal(result.assignmentDigest, EXPECTED_ASSIGNMENT_DIGEST);
    assert.equal(result.checks.length, 1);
    assert.equal(setup.materializeCalls, 1);
    assert.equal(setup.provisionCalls, 1);
    assert.equal(setup.suiteOptions.length, 1);
    const suiteInput = setup.suiteOptions[0];
    assert.ok(isRecord(suiteInput));
    const suiteIdentity = suiteInput["identity"];
    assert.ok(isRecord(suiteIdentity));
    assert.equal(suiteIdentity["assignmentDigest"], EXPECTED_ASSIGNMENT_DIGEST);
    assert.equal(suiteIdentity["receiverVmName"], VM_SPEC.vmName);
    assert.equal(suiteIdentity["gpuRuntimeName"], GPU_RUNTIME_SPEC.runtimeName);
    assert.equal(suiteInput["candidateDir"], paths.candidateStageDir);
    assert.equal(suiteInput["runRoot"], setup.preparedRunRoot);
    const timeoutMs = suiteInput["timeoutMs"];
    assert.ok(typeof timeoutMs === "number" && timeoutMs <= 160 * 60 * 1000);
    assert.equal(existsSync(path.join(paths.candidateStageDir, "kandidat.txt")), true);
    const raw = JSON.parse(readFileSync(paths.stagingSuiteResultFile, "utf8")) as unknown;
    assert.equal(isRecord(raw), true);
    validateStagingEvidence(raw, evidenceExpectation(setup.state, EXPECTED_ASSIGNMENT_DIGEST));
    assert.equal(result.evidenceDigest, stableDigest(raw));
    const guestRaw = JSON.parse(readFileSync(paths.guestResultFile, "utf8")) as unknown;
    assert.ok(isRecord(guestRaw));
    assert.equal(guestRaw["type"], "result");
    assert.equal(guestRaw["schemaVersion"], 1);
    assert.equal(path.basename(paths.guestResultFile), `${RUN_KEY}.json`);
    assert.equal(path.basename(path.dirname(paths.guestResultFile)), "results");
    assert.equal(guestRaw["runKey"], RUN_KEY);
    assert.equal(guestRaw["jobId"], STAGING_JOB_ID);
    assert.equal(guestRaw["candidateSha"], SHA_CANDIDATE);
    assert.equal(guestRaw["result"], "success");
    assert.equal(guestRaw["evidenceDigest"], result.evidenceDigest);
    const assignment = verifyRunnerAssignmentEvidenceFile({
      stateRoot: setup.config.stateRoot,
      runKey: RUN_KEY,
      signingKey: SIGNING_KEY,
      expected: {
        runId: String(RUN_ID),
        runAttempt: String(RUN_ATTEMPT),
        mainSha: SHA_MAIN,
        candidateSha: SHA_CANDIDATE,
      },
    });
    assert.equal(assignment.ok, true);
    assert.equal(assignment.payload?.assignmentDigest, EXPECTED_ASSIGNMENT_DIGEST);
    const runtimeEnv = readFileSync(
      path.join(setup.config.workRoot, RUN_KEY, "config", "runtime.env"),
      "utf8",
    );
    assert.match(runtimeEnv, /E2E_PLATFORM_WEB_URL=/);
    assert.match(runtimeEnv, /OLLAMA_BASE_URL=http:\/\/host\.docker\.internal:11434/);
    assert.match(runtimeEnv, /AI_PLANE_OLLAMA_URL=http:\/\/host\.docker\.internal:11434/);
    assert.match(runtimeEnv, /STAGING_OLLAMA_MODE=host/);
    assert.match(runtimeEnv, /STAGING_OLLAMA_TAGS_URL=http:\/\/127\.0\.0\.1:11434\/api\/tags/);
    assert.match(runtimeEnv, /PPID_MCP_RATE_LIMIT_PER_MINUTE=1000/);
    assert.doesNotMatch(runtimeEnv, /OLLAMA_HOST_PORT=/);
    const overrideMain = readFileSync(
      path.join(setup.config.workRoot, RUN_KEY, "config", "override-main.yml"),
      "utf8",
    );
    assert.match(overrideMain, /host\.docker\.internal:192\.0\.2\.10/);
    assert.doesNotMatch(overrideMain, /\n  ollama:\n/);
    const combinedArtifacts =
      readFileSync(paths.workerResultFile, "utf8") +
      readFileSync(paths.guestResultFile, "utf8") +
      readFileSync(paths.stagingSuiteResultFile, "utf8") +
      setup.logs.join("\n");
    assert.equal(combinedArtifacts.includes("token-rahasia-verifier"), false);
    assert.equal(combinedArtifacts.includes(SIGNING_KEY), false);

    const repeat = await runHostWorker({
      config: setup.config,
      signingKey: SIGNING_KEY,
      env: setup.env,
      runKey: RUN_KEY,
      stateRoot: setup.config.stateRoot,
      dependencies: {
        now: () => NOW,
        getGitHubToken: () => Promise.resolve("token-rahasia-verifier"),
        materializeCandidate: () => {
          throw new Error("tidak boleh dijalankan ulang");
        },
        provisionPreparedRun: () => {
          throw new Error("tidak boleh dijalankan ulang");
        },
        runTrustedStagingSuite: () => {
          throw new Error("tidak boleh dijalankan ulang");
        },
      },
    });
    assert.ok(repeat);
    assert.equal(repeat.result, "success");
    assert.equal(repeat.evidenceDigest, result.evidenceDigest);
  });
});

function findPython(): string | null {
  for (const candidate of [process.env["PYTHON"], "python3", "python"]) {
    if (!candidate) continue;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

const RELAY_CROSS_CHECK_SCRIPT = [
  "import importlib.util, json, os, socket, sys, threading, types",
  "relay_path, result_path, spool_dir, run_key, job_id, candidate_sha = sys.argv[1:]",
  "spec = importlib.util.spec_from_file_location('result_relay', relay_path)",
  "relay = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(relay)",
  "if result_path != os.path.join(spool_dir, run_key + '.json'):",
  "    print(json.dumps({'error': 'path hasil tidak cocok dengan spool relay'}))",
  "    sys.exit(1)",
  "args = types.SimpleNamespace(spool_dir=spool_dir, run_key=None)",
  "server, client = socket.socketpair()",
  "stop = [False]",
  "errors = []",
  "def run():",
  "    try:",
  "        relay.handle_connection(server, args, run_key, int(job_id), candidate_sha, stop)",
  "    except Exception as exc:",
  "        errors.append(str(exc))",
  "        stop[0] = True",
  "thread = threading.Thread(target=run, daemon=True)",
  "thread.start()",
  "client.sendall(json.dumps({'type': 'ready', 'runKey': run_key}, separators=(',', ':')).encode() + b'\\n')",
  "client.settimeout(5)",
  "buf = b''",
  "while b'\\n' not in buf:",
  "    chunk = client.recv(4096)",
  "    if not chunk:",
  "        break",
  "    buf += chunk",
  "stop[0] = True",
  "client.close()",
  "thread.join(5)",
  "if errors:",
  "    print(json.dumps({'error': errors[0]}))",
  "    sys.exit(1)",
  "if b'\\n' not in buf:",
  "    print(json.dumps({'error': 'relay tidak mengirim hasil'}))",
  "    sys.exit(1)",
  "print(buf.split(b'\\n', 1)[0].decode())",
].join("\n");

void test("Hasil worker host diterima relay hasil dengan path dan skema yang sama", async (t) => {
  const python = findPython();
  if (python === null) {
    t.skip("Python tidak tersedia untuk uji silang relay hasil");
    return;
  }
  await withTemp("host-worker-relay-", async (root) => {
    const setup = await setupWorkerSuccess(root);
    const paths = hostWorkerPaths(setup.config.stateRoot, RUN_KEY);
    const relayPath = fileURLToPath(
      new URL("../../infra/ephemeral-staging/relays/result-relay.py", import.meta.url),
    );
    const dispatched = spawnSync(
      python,
      [
        "-c",
        RELAY_CROSS_CHECK_SCRIPT,
        relayPath,
        paths.guestResultFile,
        path.dirname(paths.guestResultFile),
        RUN_KEY,
        String(STAGING_JOB_ID),
        SHA_CANDIDATE,
      ],
      { encoding: "utf8" },
    );
    assert.equal(dispatched.status, 0, dispatched.stderr);
    const forwarded: unknown = JSON.parse(dispatched.stdout);
    assert.deepEqual(forwarded, {
      type: "result",
      schemaVersion: 1,
      runKey: RUN_KEY,
      jobId: STAGING_JOB_ID,
      candidateSha: SHA_CANDIDATE,
      result: "success",
    });
  });
});

void test("Worker membaca token verifier dari berkas root-only dan tidak membocorkannya", async () => {
  await withTemp("host-worker-token-file-", async (root) => {
    const setup = await setupWorkerSuccess(root, { tokenFile: true });
    const result = readHostWorkerResultFile(setup.config.stateRoot, RUN_KEY);
    assert.ok(result);
    assert.equal(result.result, "success");
    const paths = hostWorkerPaths(setup.config.stateRoot, RUN_KEY);
    const combined =
      readFileSync(paths.workerResultFile, "utf8") +
      readFileSync(paths.guestResultFile, "utf8") +
      setup.logs.join("\n");
    assert.equal(combined.includes("token-rahasia-verifier"), false);
  });
});

void test("Token verifier dapat dibuat dari kredensial App host-only tanpa menulis kunci", async () => {
  await withTemp("host-worker-verifier-app-", async (root) => {
    const config = makeConfig(root);
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPath = path.join(root, "verifier.pem");
    writeSecretFile(privateKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const appPath = path.join(root, "verifier-app.json");
    writeSecretFile(appPath, JSON.stringify({ appId: 123, installationId: 456, privateKeyPath }));
    const mintedInputs: Array<{
      appId: number;
      installationId: number;
      privateKey: string;
      apiUrl: string;
      repository: string;
      nowSeconds?: number | undefined;
    }> = [];
    const mintToken = (input: (typeof mintedInputs)[number]) => {
      mintedInputs.push(input);
      return Promise.resolve({
        token: "ghs_token_app_rahasia",
        expiresAt: "2026-01-01T01:00:00Z",
      });
    };
    const token = await resolveVerifierToken({
      config,
      env: { GEMASTIK_VERIFIER_APP_FILE: appPath },
      mintToken,
      now: () => NOW,
    });
    assert.equal(token, "ghs_token_app_rahasia");
    assert.equal(mintedInputs.length, 1);
    const minted = mintedInputs[0];
    assert.ok(minted);
    assert.equal(minted.appId, 123);
    assert.equal(minted.installationId, 456);
    assert.equal(minted.apiUrl, "https://api.github.com");
    assert.equal(minted.repository, "gemastik2026/gemastik");
    assert.match(minted.privateKey, /BEGIN PRIVATE KEY/);
    assert.equal(minted.nowSeconds, Math.floor(NOW.getTime() / 1000));
    assert.equal(readFileSync(appPath, "utf8").includes("BEGIN PRIVATE KEY"), false);
    if (process.platform !== "win32") {
      chmodSync(appPath, 0o644);
      await assert.rejects(
        () =>
          resolveVerifierToken({
            config,
            env: { GEMASTIK_VERIFIER_APP_FILE: appPath },
            mintToken,
            now: () => NOW,
          }),
        /root-only/i,
      );
    }
  });
});

void test("Worker idempoten: kunci aktif mencegah duplikasi dan hasil lama tidak ditimpa", async () => {
  await withTemp("host-worker-lock-", async (root) => {
    const config = makeConfig(root, {
      cacheRoot: null,
      modelStorageRoot: path.join(root, "model-storage"),
    });
    writeLauncherConfig(config, root);
    const state = makeState();
    const store = new BrokerStateStore(config.stateRoot, () => NOW);
    store.create(state);
    writeRunnerProvisioningRecord({
      stateRoot: config.stateRoot,
      record: makeProvisioningRecord(config, state),
      signingKey: SIGNING_KEY,
      now: () => NOW,
    });
    const paths = hostWorkerPaths(config.stateRoot, RUN_KEY);
    mkdirSync(paths.runDir, { recursive: true });
    writeFileSync(
      paths.workerLockFile,
      JSON.stringify({ schemaVersion: 1, pid: 4242, runKey: RUN_KEY, stateRoot: config.stateRoot }),
      "utf8",
    );
    let suiteCalled = false;
    const result = await runHostWorker({
      config,
      signingKey: SIGNING_KEY,
      env: { BROKER_SIGNING_KEY: SIGNING_KEY },
      runKey: RUN_KEY,
      stateRoot: config.stateRoot,
      dependencies: {
        now: () => NOW,
        isProcessAlive: (pid) => pid === 4242,
        runTrustedStagingSuite: () => {
          suiteCalled = true;
          return { checks: [{ name: "x", result: "success" }] };
        },
      },
    });
    assert.equal(result, null);
    assert.equal(suiteCalled, false);
    assert.equal(existsSync(paths.workerLockFile), true);
    rmSync(paths.runDir, { recursive: true, force: true });
  });
});

void test("Worker gagal menolak penugasan yang salah dan tidak menjalankan suite", async () => {
  await withTemp("host-worker-assignment-fail-", async (root) => {
    const config = makeConfig(root, {
      cacheRoot: null,
      modelStorageRoot: path.join(root, "model-storage"),
    });
    writeLauncherConfig(config, root);
    const state = makeState();
    new BrokerStateStore(config.stateRoot, () => NOW).create(state);
    writeRunnerProvisioningRecord({
      stateRoot: config.stateRoot,
      record: makeProvisioningRecord(config, state),
      signingKey: SIGNING_KEY,
      now: () => NOW,
    });
    let materializeCalled = false;
    let suiteCalled = false;
    const result = await runHostWorker({
      config,
      signingKey: SIGNING_KEY,
      env: { BROKER_SIGNING_KEY: SIGNING_KEY },
      runKey: RUN_KEY,
      stateRoot: config.stateRoot,
      dependencies: {
        now: () => NOW,
        sleep: () => Promise.resolve(),
        logger: () => {
          void 0;
        },
        fetchImpl: fakeAssignmentFetch({ runnerName: "runner-lain" }),
        getGitHubToken: () => Promise.resolve("token-rahasia-verifier"),
        materializeCandidate: () => {
          materializeCalled = true;
        },
        runTrustedStagingSuite: () => {
          suiteCalled = true;
          return { checks: [{ name: "x", result: "success" }] };
        },
      },
    });
    assert.ok(result);
    assert.equal(result.result, "failure");
    assert.equal(result.status, "failure");
    assert.match(result.error ?? "", /penugasan/i);
    assert.equal(materializeCalled, false);
    assert.equal(suiteCalled, false);
    const paths = hostWorkerPaths(config.stateRoot, RUN_KEY);
    const guestRaw = JSON.parse(readFileSync(paths.guestResultFile, "utf8")) as unknown;
    assert.ok(isRecord(guestRaw));
    assert.equal(guestRaw["type"], "result");
    assert.equal(guestRaw["result"], "failure");
    assert.equal(guestRaw["runKey"], RUN_KEY);
    const assignment = verifyRunnerAssignmentEvidenceFile({
      stateRoot: config.stateRoot,
      runKey: RUN_KEY,
      signingKey: SIGNING_KEY,
      expected: {
        runId: String(RUN_ID),
        runAttempt: String(RUN_ATTEMPT),
        mainSha: SHA_MAIN,
        candidateSha: SHA_CANDIDATE,
      },
    });
    assert.equal(assignment.ok, false);
    const failureRaw = readFileSync(paths.workerResultFile, "utf8");
    assert.equal(failureRaw.includes("token-rahasia-verifier"), false);
  });
});

void test("Worker mencatat kegagalan suite tanpa mengaku sukses", async () => {
  await withTemp("host-worker-suite-fail-", async (root) => {
    const setup = await setupWorkerSuccess(root, { suiteFailure: true });
    const result = readHostWorkerResultFile(setup.config.stateRoot, RUN_KEY);
    assert.ok(result);
    assert.equal(result.result, "failure");
    assert.match(result.error ?? "", /suite/i);
    const paths = hostWorkerPaths(setup.config.stateRoot, RUN_KEY);
    const guestRaw = JSON.parse(readFileSync(paths.guestResultFile, "utf8")) as unknown;
    assert.ok(isRecord(guestRaw));
    assert.equal(guestRaw["type"], "result");
    assert.equal(guestRaw["result"], "failure");
    assert.equal(
      guestRaw["evidenceDigest"],
      stableDigest({
        schemaVersion: 1,
        runKey: RUN_KEY,
        result: "failure",
      }),
    );
  });
});

void test("Collect evidence hanya mengembalikan bukti yang cocok dengan digest worker, penugasan, dan validator", async () => {
  await withTemp("host-adapter-collect-", async (root) => {
    const config = makeConfig(root);
    writeLauncherConfig(config, root);
    const state = makeState();
    const env: NodeJS.ProcessEnv = { BROKER_SIGNING_KEY: SIGNING_KEY };
    const adapters = createAdapter(config, env, {});
    const paths = hostWorkerPaths(config.stateRoot, RUN_KEY);
    mkdirSync(paths.runDir, { recursive: true });
    const raw = stagingEvidenceFixture(state, ASSIGNMENT_DIGEST);
    atomicWriteJson(paths.stagingSuiteResultFile, raw, 0o600);
    const workerSuccess: HostWorkerResult = {
      schemaVersion: 1,
      runKey: RUN_KEY,
      jobId: STAGING_JOB_ID,
      candidateSha: SHA_CANDIDATE,
      status: "success",
      result: "success",
      assignmentDigest: ASSIGNMENT_DIGEST,
      evidenceDigest: stableDigest(raw),
      checks: [{ name: "platform-admin-mcp-discovery-publish", result: "success" }],
      startedAt: NOW.toISOString(),
      finishedAt: NOW.toISOString(),
    };
    atomicWriteJson(paths.workerResultFile, workerSuccess, 0o600);
    writeAssignmentEvidence(config, state);
    const request = parseEvidence();
    const evidence = await adapters.supervisor.collectStagingEvidence({
      config,
      state,
      request,
    });
    validateStagingEvidence(evidence, evidenceExpectation(state, ASSIGNMENT_DIGEST));

    atomicWriteJson(paths.workerResultFile, {
      ...workerSuccess,
      result: "failure",
      status: "failure",
    });
    await assert.rejects(
      () => adapters.supervisor.collectStagingEvidence({ config, state, request }),
      /Worker host gagal/i,
    );
    atomicWriteJson(paths.workerResultFile, workerSuccess);
    writeAssignmentEvidence(config, state, ASSIGNMENT_DIGEST);
    rmSync(paths.workerResultFile);
    await assert.rejects(
      () => adapters.supervisor.collectStagingEvidence({ config, state, request }),
      /belum tersedia/i,
    );
    atomicWriteJson(paths.workerResultFile, workerSuccess);
    const failedChecks = stagingEvidenceFixture(state, ASSIGNMENT_DIGEST, [
      { name: "platform-admin-mcp-discovery-publish", status: "failed" },
    ]);
    atomicWriteJson(paths.stagingSuiteResultFile, failedChecks, 0o600);
    atomicWriteJson(paths.workerResultFile, {
      ...workerSuccess,
      evidenceDigest: stableDigest(failedChecks),
    });
    await assert.rejects(
      () => adapters.supervisor.collectStagingEvidence({ config, state, request }),
      /tidak sukses/i,
    );
    atomicWriteJson(paths.stagingSuiteResultFile, raw, 0o600);
    atomicWriteJson(paths.workerResultFile, {
      ...workerSuccess,
      evidenceDigest: "0".repeat(64),
    });
    await assert.rejects(
      () => adapters.supervisor.collectStagingEvidence({ config, state, request }),
      /Digest bukti suite/i,
    );
    atomicWriteJson(paths.workerResultFile, workerSuccess);
    const assignmentFile = path.join(config.stateRoot, "evidence", `${RUN_KEY}.assignment.json`);
    const assignmentRaw: unknown = JSON.parse(readFileSync(assignmentFile, "utf8"));
    assert.ok(isRecord(assignmentRaw));
    writeFileSync(
      assignmentFile,
      JSON.stringify({ ...assignmentRaw, hmac: "0".repeat(64) }),
      "utf8",
    );
    await assert.rejects(
      () => adapters.supervisor.collectStagingEvidence({ config, state, request }),
      /penugasan/i,
    );
  });
});

function writeVmMetadata(
  root: string,
  vmName: string,
  overrides: Record<string, unknown> = {},
): { runDir: string; metadataPath: string } {
  const runDir = path.join(root, "launcher", RUN_KEY, vmName);
  mkdirSync(runDir, { recursive: true });
  const metadataPath = path.join(runDir, "metadata.json");
  writeFileSync(
    metadataPath,
    JSON.stringify({
      schemaVersion: 1,
      vmName,
      vmId: `qemu:${vmName}`,
      runKey: RUN_KEY,
      nonce: RUNNER_NONCE,
      runnerLabel: RUNNER_LABEL,
      pid: 999_999_999,
      startedAt: NOW.toISOString(),
      overlayPath: path.join(runDir, "overlay.qcow2"),
      jitSocketPath: path.join(runDir, "j.sock"),
      cgroupPath: path.join(root, "cgroup", vmName),
      guestImageSha256: "1".repeat(64),
      qemuSystemSha256: "2".repeat(64),
      qemuImgSha256: "3".repeat(64),
      ...overrides,
    }),
    "utf8",
  );
  return { runDir, metadataPath };
}

function setupCleanupRoot(
  root: string,
  options: { withState?: boolean; withInventory?: boolean; withVmMetadata?: boolean } = {},
): {
  config: BrokerConfig;
  state: BrokerRunState | null;
  env: NodeJS.ProcessEnv;
  adapter: ReturnType<typeof createBrokerAdapter>;
  destroyed: ReceiverVmHandle[];
  stoppedPids: number[];
  metadataRunDir: string | null;
} {
  const config = makeConfig(root);
  writeLauncherConfig(config, root);
  const state = options.withState === false ? null : makeState();
  if (state) {
    new BrokerStateStore(config.stateRoot, () => NOW).create(state);
  }
  let metadataRunDir: string | null = null;
  if (options.withVmMetadata === true && state?.receiverVm) {
    metadataRunDir = writeVmMetadata(root, state.receiverVm.vmName).runDir;
  }
  if (options.withInventory === true) {
    const created = createRunInventory({
      stateRoot: config.stateRoot,
      workRoot: config.workRoot,
      runId: String(RUN_ID),
      runAttempt: String(RUN_ATTEMPT),
      sha: SHA_CANDIDATE,
      baseSha: SHA_MAIN,
      now: () => NOW,
    });
    prepareRunDirectories(created.paths);
    mkdirSync(path.join(config.stateRoot, "runs", RUN_KEY, "candidate"), { recursive: true });
    writeFileSync(
      path.join(config.stateRoot, "runs", RUN_KEY, "candidate", "kandidat.txt"),
      "x",
      "utf8",
    );
  }
  const destroyed: ReceiverVmHandle[] = [];
  const stoppedPids: number[] = [];
  const env: NodeJS.ProcessEnv = { BROKER_SIGNING_KEY: SIGNING_KEY };
  const adapters = createAdapter(config, env, {
    now: () => NOW,
    launcher: {
      launch() {
        return Promise.reject(new Error("tidak dipakai"));
      },
      destroy(handle) {
        destroyed.push(handle);
        const runDir = path.join(root, "launcher", RUN_KEY, handle.vmName);
        if (existsSync(runDir)) rmSync(runDir, { recursive: true, force: true });
        return Promise.resolve({ ok: true, errors: [] });
      },
    },
    cleanupAdapterFactory: () => fakeCleanupAdapter(),
    verifyWorkerPid: (pid, context) => {
      assert.equal(context.runKey, RUN_KEY);
      return pid === 555 ? "match" : "dead";
    },
    stopProcess: (pid) => {
      stoppedPids.push(pid);
      return Promise.resolve(true);
    },
  });
  return { config, state, env, adapter: adapters, destroyed, stoppedPids, metadataRunDir };
}

void test("Cleanup idempoten membersihkan worker, VM, runtime, kandidat, lease, dan mempertahankan host lock serta protected path", async () => {
  await withTemp("host-adapter-cleanup-", async (root) => {
    const setup = setupCleanupRoot(root, {
      withInventory: true,
      withVmMetadata: true,
    });
    const config = setup.config;
    const paths = hostWorkerPaths(config.stateRoot, RUN_KEY);
    mkdirSync(paths.runDir, { recursive: true });
    writeFileSync(
      paths.workerPidFile,
      JSON.stringify({ schemaVersion: 1, pid: 555, runKey: RUN_KEY }),
      "utf8",
    );
    const hostLock = acquireBrokerHostLock(config.stateRoot, RUN_KEY, 60_000, NOW);
    assert.equal(existsSync(hostLock.lockFile), true);
    mkdirSync(path.join(config.workRoot, RUN_KEY, "config"), { recursive: true });
    writeFileSync(
      path.join(config.workRoot, RUN_KEY, ".ephemeral-run.json"),
      '{"marker":"ephemeral-staging-run"}\n',
      "utf8",
    );
    mkdirSync(path.dirname(paths.guestResultFile), { recursive: true });
    writeFileSync(
      paths.guestResultFile,
      JSON.stringify({
        type: "result",
        schemaVersion: 1,
        runKey: RUN_KEY,
        jobId: STAGING_JOB_ID,
        candidateSha: SHA_CANDIDATE,
        result: "success",
      }),
      "utf8",
    );
    const protectedFile = path.join(root, "protected", "data.txt");
    writeFileSync(protectedFile, "produksi", "utf8");
    const result = await setup.adapter.supervisor.cleanup({
      config,
      request: parseFinalize(),
      state: setup.state,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.residue, []);
    assert.equal(result.protectedIntact, true);
    assert.equal(
      result.removed.some((entry) => entry.kind === "vm"),
      true,
    );
    assert.equal(
      result.removed.some((entry) => entry.kind === "process" && entry.id === "555"),
      true,
    );
    assert.equal(
      result.discovered.some((entry) => entry.kind === "vm"),
      true,
    );
    assert.equal(setup.destroyed.length, 1);
    assert.deepEqual(setup.stoppedPids, [555]);
    assert.equal(setup.metadataRunDir !== null && existsSync(setup.metadataRunDir), false);
    assert.equal(existsSync(setup.metadataRunDir ?? ""), false);
    assert.equal(existsSync(paths.candidateStageDir), false);
    assert.equal(existsSync(paths.guestResultFile), false);
    assert.equal(
      result.removed.some((entry) => entry.kind === "file"),
      true,
    );
    assert.equal(existsSync(path.join(config.workRoot, RUN_KEY)), false);
    assert.equal(readFileSync(protectedFile, "utf8"), "produksi");
    assert.equal(existsSync(runLockFile(config.stateRoot)), true);
    assert.equal(existsSync(hostLock.lockFile), true);
    const inventory: RunInventory | null = loadRunInventory(config.stateRoot, RUN_KEY);
    assert.ok(inventory);
    assert.equal(inventory.status, "cleaned");
    assert.ok(Date.parse(inventory.lease.expiresAt) <= NOW.getTime());

    const repeat = await setup.adapter.supervisor.cleanup({
      config,
      request: parseFinalize(),
      state: setup.state,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(repeat.ok, true);
    assert.deepEqual(repeat.residue, []);
    assert.equal(repeat.protectedIntact, true);
    assert.equal(existsSync(runLockFile(config.stateRoot)), true);
  });
});

void test("Cleanup aman untuk provisioning sebagian dengan state null dan metadata yatim", async () => {
  await withTemp("host-adapter-cleanup-partial-", async (root) => {
    const setup = setupCleanupRoot(root, { withState: false });
    const result: BrokerSupervisorCleanupResult = await setup.adapter.supervisor.cleanup({
      config: setup.config,
      request: parseFinalize(),
      state: null,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.discovered, []);
    assert.deepEqual(result.residue, []);
    assert.equal(result.protectedIntact, true);

    const orphanVmName = "gemastik-jit-1001-1-orphan-1234";
    const orphan = writeVmMetadata(root, orphanVmName, {
      nonce: "orphan-1234",
      runnerLabel: RUNNER_LABEL,
    });
    const withOrphan = await setup.adapter.supervisor.cleanup({
      config: setup.config,
      request: parseFinalize(),
      state: null,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(withOrphan.ok, true);
    assert.deepEqual(withOrphan.residue, []);
    assert.equal(
      withOrphan.removed.some((entry) => entry.kind === "vm" && entry.id === orphanVmName),
      true,
    );
    assert.equal(existsSync(orphan.runDir), false);
  });
});

void test("Cleanup melaporkan residu dan tidak menghapus protected path yang hilang", async () => {
  await withTemp("host-adapter-cleanup-residue-", async (root) => {
    const setup = setupCleanupRoot(root, { withVmMetadata: false });
    const vmName = VM_SPEC.vmName;
    writeVmMetadata(root, vmName, { vmId: "qemu:palsu" });
    const failingAdapter = createAdapter(setup.config, setup.env, {
      now: () => NOW,
      launcher: {
        launch() {
          return Promise.reject(new Error("tidak dipakai"));
        },
        destroy() {
          return Promise.resolve({ ok: false, errors: ["destroy gagal"] });
        },
      },
      verifyWorkerPid: () => "dead",
    });
    const result = await failingAdapter.supervisor.cleanup({
      config: setup.config,
      request: parseFinalize(),
      state: setup.state,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(result.ok, false);
    assert.ok(result.residue.some((entry) => entry.startsWith("vm:")));

    const missingProtected = path.join(root, "protected-hilang");
    const missingResult = await failingAdapter.supervisor.cleanup({
      config: setup.config,
      request: parseFinalize(),
      state: setup.state,
      protectedPaths: [missingProtected],
    });
    assert.equal(missingResult.protectedIntact, false);
    assert.equal(missingResult.ok, false);
    assert.ok(missingResult.residue.includes("protected-path:berubah"));
  });
});

void test("Cleanup fallback membereskan VM mati saat destroy gagal dan Scoped Docker cleanup menolak residu", async () => {
  await withTemp("host-adapter-cleanup-fallback-", async (root) => {
    const setup = setupCleanupRoot(root, { withVmMetadata: false });
    const vmName = VM_SPEC.vmName;
    const meta = writeVmMetadata(root, vmName, { pid: 999_999_999 });
    let stopCalled = false;
    const fallbackAdapter = createAdapter(setup.config, setup.env, {
      now: () => NOW,
      launcher: {
        launch() {
          return Promise.reject(new Error("tidak dipakai"));
        },
        destroy() {
          return Promise.resolve({ ok: false, errors: ["destroy gagal"] });
        },
      },
      verifyWorkerPid: () => "dead",
      isProcessAlive: () => {
        stopCalled = true;
        return false;
      },
      cleanupAdapterFactory: () =>
        fakeCleanupAdapter({
          removeContainer: () => false,
          listRunResources: () => [{ kind: "container", id: "sisa" }],
        }),
    });
    const result = await fallbackAdapter.supervisor.cleanup({
      config: setup.config,
      request: parseFinalize(),
      state: setup.state,
      protectedPaths: [path.join(root, "protected")],
    });
    assert.equal(stopCalled, true);
    assert.equal(
      result.removed.some((entry) => entry.kind === "vm" && entry.id === vmName),
      true,
    );
    assert.equal(existsSync(meta.runDir), false);
    assert.ok(result.discovered.some((entry) => entry.kind === "container" && entry.id === "sisa"));
    assert.ok(result.residue.some((entry) => entry.includes("container:sisa")));
    assert.equal(result.ok, false);
  });
});

void test("Akses runtime rootless membuka kandidat dan bind mount tanpa membuka berkas worker", async (t) => {
  if (process.platform !== "linux" || typeof process.getgid !== "function") {
    t.skip("Khusus Linux dengan gid proses");
    return;
  }
  const gid = process.getgid();
  await withTemp("rootless-access-", (root) => {
    const stateRunDir = path.join(root, "state", "runs", RUN_KEY);
    const candidateDir = path.join(stateRunDir, "candidate");
    const runRoot = path.join(root, "work", RUN_KEY);
    const aiPlaneHome = path.join(runRoot, "ai-plane-home");
    mkdirSync(candidateDir, { recursive: true, mode: 0o700 });
    mkdirSync(path.join(aiPlaneHome, "data"), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(stateRunDir, "inventory.json"), "{}", { mode: 0o600 });
    writeFileSync(path.join(candidateDir, "source.ts"), "export const nilai = 1;\n", {
      mode: 0o600,
    });
    const uid = process.getuid?.() ?? gid;
    prepareRootlessRuntimeAccess({
      stateRunDir,
      candidateDir,
      runRoot,
      runtimeUid: uid,
      runtimeGid: gid,
      runKey: RUN_KEY,
    });
    assert.equal(lstatSync(stateRunDir).gid, gid);
    assert.equal(lstatSync(stateRunDir).mode & 0o010, 0o010);
    assert.equal(lstatSync(path.join(stateRunDir, "inventory.json")).mode & 0o040, 0);
    assert.equal(lstatSync(path.join(candidateDir, "source.ts")).gid, gid);
    assert.equal(lstatSync(path.join(candidateDir, "source.ts")).mode & 0o040, 0o040);
    assert.equal(existsSync(path.join(aiPlaneHome, "data", "ollama")), false);
    assert.equal(lstatSync(path.join(aiPlaneHome, "data", "mineru-api")).uid, uid);
    assert.equal(lstatSync(path.join(aiPlaneHome, "data", "mineru-api")).gid, gid);
    assert.equal(lstatSync(path.join(aiPlaneHome, "data", "mineru-api")).mode & 0o777, 0o777);
    assert.equal(lstatSync(runRoot).gid, gid);
    for (const shared of ["cache", "tmp", "deps"]) {
      const directory = path.join(runRoot, shared);
      assert.equal(lstatSync(directory).gid, gid);
      assert.equal(lstatSync(directory).mode & 0o050, 0o050);
    }
    assert.equal(lstatSync(path.join(runRoot, "cache-overlay")).gid, gid);
    assert.equal(lstatSync(path.join(runRoot, "cache-overlay")).mode & 0o770, 0o770);
    assert.equal(lstatSync(path.join(runRoot, "cache-overlay", "build")).mode & 0o770, 0o770);
  });
});
