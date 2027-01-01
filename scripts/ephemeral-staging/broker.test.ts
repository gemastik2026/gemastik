import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyRunnerAssignmentEvidenceFile, writeRunnerAssignmentEvidence } from "./assignment.ts";
import { isRecord } from "./util.ts";
import {
  buildPinnedLauncherEnvironment,
  createBrokerSupervisorAdapter,
  createControllerLauncherAdapter,
  createFailClosedSupervisorAdapter,
  launchPinnedProcess,
  verifyPinnedExecutable,
} from "./broker-adapters.ts";
import type { BrokerLauncherAdapter, BrokerSupervisorAdapter } from "./broker-adapters.ts";
import { runBrokerCli } from "./broker-cli.ts";
import {
  collectBrokerStagingEvidence,
  finalizeBroker,
  launchJitRunner,
  provisionBroker,
} from "./broker-commands.ts";
import { assertRequestMatchesConfig, validateBrokerConfig } from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import {
  createBrokerInventoryManifest,
  signBrokerCleanupEvidence,
  validateStagingEvidence,
  verifyBrokerCleanupEvidence,
  verifyStagingEvidence,
} from "./broker-evidence.ts";
import type { BrokerCleanupEvidencePayload } from "./broker-evidence.ts";
import {
  BrokerError,
  parseBrokerRequestText,
  readBrokerRequest,
  requestBindingDigest,
  runnerNonceFromLabel,
} from "./broker-request.ts";
import type {
  FinalizeRequest,
  LaunchJitRunnerRequest,
  ProvisionRequest,
  StagingEvidenceRequest,
} from "./broker-request.ts";
import { BrokerStateStore, leaseIsActive } from "./broker-state.ts";
import type { BrokerRunState } from "./broker-state.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import type { RunnerVmController } from "./isolation.ts";
import { acquireHostLock, runLockFile } from "./runtime.ts";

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

function runKeyFor(runId: number): string {
  return `${String(runId)}-1`;
}

function runnerLabelFor(runId: number): string {
  return `gemastik-ephemeral-${String(runId)}-1-run-${String(runId)}-1`;
}

function bufferStream(chunks: readonly Buffer[]): AsyncIterable<Buffer, undefined> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Buffer, undefined> {
      let index = 0;
      return {
        next(): Promise<IteratorResult<Buffer, undefined>> {
          const value = chunks[index];
          if (value === undefined) {
            return Promise.resolve({ done: true, value: undefined });
          }
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

async function withTempAsync<T>(
  prefix: string,
  callback: (root: string) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return await callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function baseFields(): Record<string, unknown> {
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

function provisionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseFields(),
    action: "provision",
    headRepository: { id: REPOSITORY_ID, fullName: REPOSITORY },
    jobId: STAGING_JOB_ID,
    ...overrides,
  };
}

function launchPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseFields(),
    action: "launch-jit-runner",
    jobId: STAGING_JOB_ID,
    jitConfig: "encoded-jit-config-token",
    ...overrides,
  };
}

function evidencePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseFields(),
    action: "staging-evidence",
    jobId: STAGING_JOB_ID,
    ...overrides,
  };
}

function finalizePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseFields(),
    action: "finalize",
    jobId: CLEANUP_JOB_ID,
    stagingJobId: STAGING_JOB_ID,
    ...overrides,
  };
}

function parseProvision(overrides: Record<string, unknown> = {}): ProvisionRequest {
  return parseBrokerRequestText(JSON.stringify(provisionPayload(overrides)), "provision");
}

function parseLaunch(overrides: Record<string, unknown> = {}): LaunchJitRunnerRequest {
  return parseBrokerRequestText(JSON.stringify(launchPayload(overrides)), "launch-jit-runner");
}

function parseEvidence(overrides: Record<string, unknown> = {}): StagingEvidenceRequest {
  return parseBrokerRequestText(JSON.stringify(evidencePayload(overrides)), "staging-evidence");
}

function parseFinalize(overrides: Record<string, unknown> = {}): FinalizeRequest {
  return parseBrokerRequestText(JSON.stringify(finalizePayload(overrides)), "finalize");
}

function makeConfig(root: string, overrides: Record<string, unknown> = {}): BrokerConfig {
  mkdirSync(path.join(root, "controller"), { recursive: true });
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
    leaseTtlMs: 60_000,
    hostLockTtlMs: 60_000,
    protectedPaths: [path.join(root, "protected")],
    ...overrides,
  });
}

interface FakeLauncher extends BrokerLauncherAdapter {
  launches: number;
  destroys: number;
}

function makeFakeLauncher(
  options: { failLaunch?: boolean; destroyOk?: boolean } = {},
): FakeLauncher {
  let launches = 0;
  let destroys = 0;
  return {
    get launches() {
      return launches;
    },
    get destroys() {
      return destroys;
    },
    launch(input) {
      launches += 1;
      if (options.failLaunch) return Promise.reject(new Error("launcher gagal"));
      return Promise.resolve({
        handle: {
          vmName: input.spec.vmName,
          vmId: "vm-abc",
          runnerLabel: input.spec.runnerLabel,
          nonce: input.spec.nonce,
        },
        observed: input.spec,
      });
    },
    destroy() {
      destroys += 1;
      return Promise.resolve(
        options.destroyOk === false
          ? { ok: false, errors: ["destroy gagal"] }
          : { ok: true, errors: [] },
      );
    },
  };
}

function stagingEvidenceFixture(
  receiverVmName: string,
  gpuRuntimeName: string,
  overrides: Record<string, unknown> = {},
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
          imageId: IMAGE_DIGEST,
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
    checks: [{ name: "platform-admin-mcp-discovery-publish", status: "success", durationMs: 10 }],
    assignmentDigest: ASSIGNMENT_DIGEST,
    execution: {
      runtime: "supervisor-gpu-runtime",
      receiverVm: receiverVmName,
      gpuRuntime: gpuRuntimeName,
      runnerVmSeparated: true,
    },
    imageIdentityVerified: true,
    sanitized: true,
    generatedAt: new Date().toISOString(),
    ...overrides,
  };
}

interface FakeSupervisorSetup {
  adapter: BrokerSupervisorAdapter;
  dispatched: unknown[];
  cleanupCalls: number;
  setEvidence: (evidence: unknown) => void;
  setCleanup: (result: {
    ok: boolean;
    removed: Array<{ kind: string; id: string }>;
    discovered: Array<{ kind: string; id: string }>;
    residue: string[];
    protectedIntact: boolean;
  }) => void;
  setPreflight: (result: { ok: boolean; errors: string[] }) => void;
}

function makeFakeSupervisor(initialEvidence: unknown): FakeSupervisorSetup {
  let evidence = initialEvidence;
  let cleanup = {
    ok: true,
    removed: [] as Array<{ kind: string; id: string }>,
    discovered: [] as Array<{ kind: string; id: string }>,
    residue: [] as string[],
    protectedIntact: true,
  };
  let preflight = { ok: true, errors: [] as string[] };
  const dispatched: unknown[] = [];
  const adapter = createBrokerSupervisorAdapter({
    preflight: () => Promise.resolve(preflight),
    dispatch: (input) => {
      dispatched.push(input);
      return Promise.resolve({ handle: "supervisor-job-1" });
    },
    collectStagingEvidence: () => Promise.resolve(evidence),
    cleanup: () => {
      setup.cleanupCalls += 1;
      return Promise.resolve(cleanup);
    },
  });
  const setup: FakeSupervisorSetup = {
    adapter,
    dispatched,
    cleanupCalls: 0,
    setEvidence: (next) => {
      evidence = next;
    },
    setCleanup: (next) => {
      cleanup = next;
    },
    setPreflight: (next) => {
      preflight = next;
    },
  };
  return setup;
}

async function setupLaunchedRun(
  root: string,
  options: {
    current?: { value: Date };
    supervisor?: FakeSupervisorSetup;
    launcher?: FakeLauncher;
    configOverrides?: Record<string, unknown>;
    provisionOverrides?: Record<string, unknown>;
    launchOverrides?: Record<string, unknown>;
  } = {},
): Promise<{
  config: BrokerConfig;
  store: BrokerStateStore;
  now: () => Date;
  supervisor: FakeSupervisorSetup;
  launcher: FakeLauncher;
  state: BrokerRunState;
  provision: ProvisionRequest;
  launch: LaunchJitRunnerRequest;
}> {
  const current = options.current ?? { value: new Date("2026-01-01T00:00:00Z") };
  const now = () => current.value;
  const config = makeConfig(root, options.configOverrides);
  const store = new BrokerStateStore(config.stateRoot, now);
  const launcher = options.launcher ?? makeFakeLauncher();
  const supervisor = options.supervisor ?? makeFakeSupervisor({});
  const provision = parseProvision(options.provisionOverrides);
  const launch = parseLaunch(options.launchOverrides);
  const context = {
    config,
    signingKey: SIGNING_KEY,
    launcher,
    supervisor: supervisor.adapter,
    store,
    now,
  };
  await provisionBroker(provision, context);
  await launchJitRunner(launch, context);
  const state = store.read(provision.runKey);
  assert.ok(state);
  return {
    config,
    store,
    now,
    supervisor,
    launcher,
    state,
    provision,
    launch,
  };
}

function writeAssignmentEvidence(config: BrokerConfig, state: BrokerRunState): void {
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
      assignmentDigest: ASSIGNMENT_DIGEST,
      ok: true,
      verifiedAt: new Date().toISOString(),
    },
  });
}

void test("Parser permintaan broker membaca satu kali dan menolak kontrak yang menyimpang", async () => {
  const provision = parseProvision();
  const launch = parseLaunch();
  const evidence = parseEvidence();
  const finalize = parseFinalize();
  assert.equal(provision.action, "provision");
  assert.equal(launch.action, "launch-jit-runner");
  assert.equal(evidence.action, "staging-evidence");
  assert.equal(finalize.action, "finalize");
  assert.equal(requestBindingDigest(provision), requestBindingDigest(launch));
  assert.equal(requestBindingDigest(provision), requestBindingDigest(evidence));
  assert.equal(requestBindingDigest(provision), requestBindingDigest(finalize));
  assert.notEqual(
    requestBindingDigest(provision),
    requestBindingDigest(parseProvision({ candidateSha: SHA_MAIN })),
  );
  assert.equal(runnerNonceFromLabel(RUNNER_LABEL, RUN_KEY), RUNNER_NONCE);
  assert.equal(
    parseBrokerRequestText(JSON.stringify(provisionPayload({ jobId: 7007 })), "provision").jobId,
    7007,
  );

  const invalidCases: Array<{
    name: string;
    text: string;
    action: "provision" | "launch-jit-runner" | "staging-evidence" | "finalize";
  }> = [
    {
      name: "field asing",
      text: JSON.stringify(provisionPayload({ extra: true })),
      action: "provision",
    },
    {
      name: "field hilang",
      text: JSON.stringify(
        Object.fromEntries(
          Object.entries(provisionPayload()).filter(([key]) => key !== "runnerId"),
        ),
      ),
      action: "provision",
    },
    {
      name: "action salah",
      text: JSON.stringify(launchPayload()),
      action: "provision",
    },
    {
      name: "angka string",
      text: JSON.stringify(provisionPayload({ runId: String(RUN_ID) })),
      action: "provision",
    },
    {
      name: "cold promosi",
      text: JSON.stringify(provisionPayload({ mode: "cold", promotionEnabled: true })),
      action: "provision",
    },
    {
      name: "workflow ref repo lain",
      text: JSON.stringify(
        provisionPayload({
          workflowRef: "orang/lain/.github/workflows/nightly.yml@refs/heads/main",
        }),
      ),
      action: "provision",
    },
    {
      name: "head repo beda",
      text: JSON.stringify(
        provisionPayload({ headRepository: { id: REPOSITORY_ID, fullName: "orang/lain" } }),
      ),
      action: "provision",
    },
    {
      name: "label runKey salah",
      text: JSON.stringify(
        provisionPayload({
          runnerLabel: `gemastik-ephemeral-9999-1-${RUNNER_NONCE}`,
        }),
      ),
      action: "provision",
    },
    {
      name: "jit config spasi",
      text: JSON.stringify(launchPayload({ jitConfig: "berisi spasi" })),
      action: "launch-jit-runner",
    },
    {
      name: "finalize nonce pendek",
      text: JSON.stringify(
        finalizePayload({
          runnerLabel: `gemastik-ephemeral-${RUN_KEY}-pendek`,
        }),
      ),
      action: "finalize",
    },
  ];
  for (const entry of invalidCases) {
    assert.throws(() => parseBrokerRequestText(entry.text, entry.action), BrokerError, entry.name);
  }

  const text = JSON.stringify(provisionPayload()) + "\n";
  const read = await readBrokerRequest(
    bufferStream([Buffer.from(text.slice(0, 20), "utf8"), Buffer.from(text.slice(20), "utf8")]),
    "provision",
  );
  assert.equal(read.runKey, RUN_KEY);
  await assert.rejects(
    readBrokerRequest(bufferStream([Buffer.from("{}", "utf8")]), "provision"),
    BrokerError,
  );
  await assert.rejects(
    readBrokerRequest(bufferStream([Buffer.from("x".repeat(100), "utf8")]), "provision", 10),
    BrokerError,
  );
  await assert.rejects(
    readBrokerRequest(bufferStream([Buffer.from([0xff, 0xfe])]), "provision"),
    BrokerError,
  );
});

void test("Konfigurasi broker menolak target ganda, path relatif, dan konflik sumber kunci", () => {
  const root = mkdtempSync(path.join(tmpdir(), "broker-config-"));
  try {
    const config = makeConfig(root);
    assert.equal(config.target.repositoryId, REPOSITORY_ID);
    assert.throws(() =>
      validateBrokerConfig({
        schemaVersion: 1,
        target: { repository: REPOSITORY, repositoryId: REPOSITORY_ID, extra: "x" },
        stateRoot: path.join(root, "state"),
        workRoot: path.join(root, "runs"),
        controllerRoot: path.join(root, "controller"),
        adapterModule: path.join(root, "adapter.mjs"),
        workflowPath: ".github/workflows/nightly.yml",
        gpuDevices: ["1"],
        signingKeyEnv: "KEY",
      }),
    );
    assert.throws(() =>
      validateBrokerConfig({
        schemaVersion: 1,
        target: { repository: REPOSITORY, repositoryId: REPOSITORY_ID },
        stateRoot: "state-relatif",
        workRoot: path.join(root, "runs"),
        controllerRoot: path.join(root, "controller"),
        adapterModule: path.join(root, "adapter.mjs"),
        workflowPath: ".github/workflows/nightly.yml",
        gpuDevices: ["1"],
        signingKeyEnv: "KEY",
      }),
    );
    assert.throws(() =>
      validateBrokerConfig({
        schemaVersion: 1,
        target: { repository: REPOSITORY, repositoryId: REPOSITORY_ID },
        stateRoot: path.join(root, "state"),
        workRoot: path.join(root, "runs"),
        controllerRoot: path.join(root, "controller"),
        adapterModule: path.join(root, "adapter.mjs"),
        workflowPath: ".github/workflows/nightly.yml",
        gpuDevices: ["all"],
        signingKeyEnv: "KEY",
      }),
    );
    assert.throws(
      () =>
        validateBrokerConfig({
          schemaVersion: 1,
          target: { repository: REPOSITORY, repositoryId: REPOSITORY_ID },
          stateRoot: path.join(root, "state"),
          workRoot: path.join(root, "runs"),
          controllerRoot: path.join(root, "controller"),
          adapterModule: path.join(root, "adapter.mjs"),
          workflowPath: ".github/workflows/nightly.yml",
          gpuDevices: ["1"],
          signingKeyEnv: "KEY",
          signingKeyFile: path.join(root, "key"),
        }),
      BrokerError,
    );
    assert.throws(() => {
      assertRequestMatchesConfig(parseProvision({ repositoryId: REPOSITORY_ID + 1 }), config);
    }, BrokerError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Provision broker fail-closed untuk karantina, lease aktif, preflight, dan target", async () => {
  await withTempAsync("broker-provision-", async (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const config = makeConfig(root);
    const store = new BrokerStateStore(config.stateRoot, () => current.value);
    const launcher = makeFakeLauncher();
    const supervisor = makeFakeSupervisor({});
    const context = {
      config,
      signingKey: SIGNING_KEY,
      launcher,
      supervisor: supervisor.adapter,
      store,
      now: () => current.value,
    };

    const first = await provisionBroker(parseProvision(), context);
    assert.equal(first.ok, true);
    assert.equal(first.idempotent, false);
    assert.equal(existsSync(runLockFile(config.stateRoot)), true);
    let state = store.read(first.runKey);
    assert.ok(state);
    assert.equal(state.status, "provisioned");
    assert.equal(leaseIsActive(state, current.value), true);

    const second = await provisionBroker(parseProvision(), context);
    assert.equal(second.idempotent, true);
    assert.equal(second.status, "provisioned");
    await assert.rejects(
      () => provisionBroker(parseProvision({ candidateSha: SHA_MAIN }), context),
      BrokerError,
    );
    await assert.rejects(
      () =>
        provisionBroker(
          parseProvision({
            runId: RUN_ID + 1,
            runAttempt: 1,
            runKey: runKeyFor(RUN_ID + 1),
            runnerLabel: runnerLabelFor(RUN_ID + 1),
          }),
          context,
        ),
      BrokerError,
    );

    current.value = new Date(current.value.getTime() + 120_000);
    await assert.rejects(() => launchJitRunner(parseLaunch(), context), BrokerError);
    await assert.rejects(
      () =>
        provisionBroker(
          parseProvision({
            runId: RUN_ID + 1,
            runAttempt: 1,
            runKey: runKeyFor(RUN_ID + 1),
            runnerLabel: runnerLabelFor(RUN_ID + 1),
          }),
          context,
        ),
      /belum dibersihkan/,
    );

    const cleanup = await finalizeBroker(parseFinalize(), {
      ...context,
      supervisor: createBrokerSupervisorAdapter({
        preflight: () => Promise.resolve({ ok: true, errors: [] }),
        dispatch: () => Promise.resolve({ handle: "x" }),
        collectStagingEvidence: () => Promise.resolve({}),
        cleanup: () =>
          Promise.resolve({
            ok: true,
            removed: [],
            discovered: [],
            residue: [],
            protectedIntact: true,
          }),
      }),
    });
    assert.equal(cleanup.exitCode, 0);
    state = store.read(first.runKey);
    assert.equal(state?.status, "cleaned");

    supervisor.setPreflight({ ok: false, errors: ["kapasitas kurang"] });
    await assert.rejects(
      () =>
        provisionBroker(
          parseProvision({
            runId: RUN_ID + 2,
            runAttempt: 1,
            runKey: runKeyFor(RUN_ID + 2),
            runnerLabel: runnerLabelFor(RUN_ID + 2),
          }),
          context,
        ),
      /preflight/i,
    );
    assert.equal(store.read(runKeyFor(RUN_ID + 2)), null);
    assert.equal(existsSync(runLockFile(config.stateRoot)), false);

    const oldLock = acquireHostLock({
      stateRoot: config.stateRoot,
      runKey: "9999-1",
      owner: "broker:9999-1",
      ttlMs: 60_000,
      now: () => current.value,
    });
    assert.equal(existsSync(oldLock.lockFile), true);
    writeFileSync(
      path.join(config.stateRoot, "host-quarantine.json"),
      JSON.stringify({
        schemaVersion: 1,
        quarantinedAt: current.value.toISOString(),
        runId: String(RUN_ID + 3),
        runAttempt: "1",
        runKey: runKeyFor(RUN_ID + 3),
        sha: SHA_CANDIDATE,
        reason: "residu",
        residue: ["container:x"],
      }),
    );
    await assert.rejects(
      () =>
        provisionBroker(
          parseProvision({
            runId: RUN_ID + 3,
            runAttempt: 1,
            runKey: runKeyFor(RUN_ID + 3),
            runnerLabel: runnerLabelFor(RUN_ID + 3),
          }),
          context,
        ),
      /dikarantina/,
    );
  });
});

void test("Launch JIT membangun isolasi, mencatat provisioning bertanda tangan, dan menolak duplikat", async () => {
  await withTempAsync("broker-launch-", async (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const config = makeConfig(root);
    const store = new BrokerStateStore(config.stateRoot, () => current.value);
    const launcher = makeFakeLauncher();
    const supervisor = makeFakeSupervisor({});
    const context = {
      config,
      signingKey: SIGNING_KEY,
      launcher,
      supervisor: supervisor.adapter,
      store,
      now: () => current.value,
      createGpuNonce: () => "gpu-nonce-1234",
    };
    await provisionBroker(parseProvision(), context);
    const result = await launchJitRunner(parseLaunch(), context);
    assert.equal(result.action, "launch-jit-runner");
    assert.equal(result.gpuRuntimeName, `gemastik-gpu-${RUN_KEY}-gpu-nonce-1234`);
    assert.equal(result.receiverVmName, `gemastik-jit-${RUN_KEY}-${RUNNER_NONCE}`);
    const state = store.read(RUN_KEY);
    assert.ok(state);
    assert.equal(state.status, "launched");
    assert.equal(state.receiverVm?.runnerLabel, RUNNER_LABEL);
    assert.equal(state.gpuRuntime?.runtimeName, result.gpuRuntimeName);
    assert.equal(
      state.jitConfigDigest,
      createHash("sha256").update("encoded-jit-config-token").digest("hex"),
    );
    assert.equal(JSON.stringify(state).includes("encoded-jit-config-token"), false);
    assert.equal(
      state.resources.some((resource) => resource.kind === "vm"),
      true,
    );

    const provisioningFile = path.join(config.stateRoot, "runs", state.runKey, "provisioning.json");
    const provisioningRaw = JSON.parse(readFileSync(provisioningFile, "utf8")) as unknown;
    assert.equal(
      typeof provisioningRaw === "object" && provisioningRaw !== null && "hmac" in provisioningRaw,
      true,
    );
    assert.equal(supervisor.dispatched.length, 1);
    const dispatched = supervisor.dispatched[0];
    assert.equal(
      typeof dispatched === "object" &&
        dispatched !== null &&
        "receiverVm" in dispatched &&
        dispatched.receiverVm !== null &&
        typeof dispatched.receiverVm === "object" &&
        "runnerLabel" in dispatched.receiverVm &&
        dispatched.receiverVm.runnerLabel === RUNNER_LABEL,
      true,
    );

    await assert.rejects(() => launchJitRunner(parseLaunch(), context), BrokerError);
    await assert.rejects(
      () => launchJitRunner(parseLaunch({ runnerId: RUNNER_ID + 1 }), context),
      BrokerError,
    );
    const missingLauncher = makeFakeLauncher();
    const missingContext = {
      ...context,
      launcher: missingLauncher,
      store: new BrokerStateStore(config.stateRoot, () => current.value),
    };
    await assert.rejects(
      () =>
        launchJitRunner(
          parseLaunch({
            runId: 8888,
            runKey: "8888-1",
            runnerLabel: runnerLabelFor(8888),
          }),
          { ...missingContext, config },
        ),
      BrokerError,
    );

    const failRoot = path.join(root, "fail");
    mkdirSync(failRoot, { recursive: true });
    const failConfig = makeConfig(failRoot);
    const failStore = new BrokerStateStore(failConfig.stateRoot, () => current.value);
    const failLauncher = makeFakeLauncher({ failLaunch: true });
    const failSupervisor = makeFakeSupervisor({});
    const failContext = {
      config: failConfig,
      signingKey: SIGNING_KEY,
      launcher: failLauncher,
      supervisor: failSupervisor.adapter,
      store: failStore,
      now: () => current.value,
    };
    await provisionBroker(parseProvision(), failContext);
    await assert.rejects(() => launchJitRunner(parseLaunch(), failContext), BrokerError);
    assert.equal(failStore.read(RUN_KEY)?.status, "failed");
  });
});

void test("Adapter launcher controller memverifikasi isolasi dan memusnahkan VM gagal", async () => {
  const nonce = RUNNER_NONCE;
  const spec = {
    schemaVersion: 1 as const,
    kind: "jit-receiver-vm" as const,
    runId: String(RUN_ID),
    runAttempt: String(RUN_ATTEMPT),
    runKey: RUN_KEY,
    vmName: `gemastik-jit-${RUN_KEY}-${nonce}`,
    runnerLabel: RUNNER_LABEL,
    nonce,
    disposable: true as const,
    gpuDevices: [],
    gpuPassthrough: false as const,
    hostMounts: [],
    cacheMounts: [],
    appCredentials: [],
    dockerSocket: false as const,
    privileged: false as const,
    network: {
      mode: "isolated-egress" as const,
      productionLan: false,
      hostNetwork: false,
      hostControl: false,
      allowedEgress: ["github.com"],
    },
    controlChannel: {
      mode: "result-only" as const,
      shell: false,
      forwarding: false,
      hostSocket: false,
    },
  };
  let creates = 0;
  let destroys = 0;
  let deliveries = 0;
  let observed: unknown = spec;
  const controller: RunnerVmController = {
    provisionReceiverVm() {
      creates += 1;
      return {
        vmName: spec.vmName,
        vmId: "vm-1",
        runnerLabel: spec.runnerLabel,
        nonce: spec.nonce,
      };
    },
    observeReceiverVm() {
      return observed;
    },
    deliverJitConfigOnce() {
      deliveries += 1;
    },
    destroyReceiverVm() {
      destroys += 1;
      return { ok: true, errors: [] };
    },
  };
  const adapter = createControllerLauncherAdapter(controller);
  const result = await adapter.launch({
    spec,
    jitConfig: "encoded-token",
    runKey: spec.runKey,
    runnerId: RUNNER_ID,
    runnerLabel: spec.runnerLabel,
  });
  assert.equal(result.handle.vmId, "vm-1");
  assert.equal(creates, 1);
  assert.equal(deliveries, 1);
  assert.equal(destroys, 0);

  observed = { ...spec, gpuPassthrough: true };
  await assert.rejects(
    () =>
      adapter.launch({
        spec,
        jitConfig: "encoded-token",
        runKey: spec.runKey,
        runnerId: RUNNER_ID,
        runnerLabel: spec.runnerLabel,
      }),
    BrokerError,
  );
  assert.equal(destroys, 1);
  assert.equal(deliveries, 1);
});

void test("Bukti staging memerlukan bukti penugasan bertanda tangan dan menandatangani HMAC", async () => {
  await withTempAsync("broker-evidence-", async (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const supervisor = makeFakeSupervisor({});
    const setup = await setupLaunchedRun(root, {
      current,
      supervisor,
      configOverrides: { protectedPaths: [path.join(root, "protected")] },
    });
    const context = {
      config: setup.config,
      signingKey: SIGNING_KEY,
      launcher: setup.launcher,
      supervisor: supervisor.adapter,
      store: setup.store,
      now: setup.now,
    };
    const request = parseEvidence();
    await assert.rejects(() => collectBrokerStagingEvidence(request, context), /penugasan/i);
    writeAssignmentEvidence(setup.config, setup.state);
    const assignment = verifyRunnerAssignmentEvidenceFile({
      stateRoot: setup.config.stateRoot,
      runKey: setup.state.runKey,
      signingKey: SIGNING_KEY,
      expected: {
        runId: String(RUN_ID),
        runAttempt: String(RUN_ATTEMPT),
        mainSha: SHA_MAIN,
        candidateSha: SHA_CANDIDATE,
      },
    });
    assert.equal(assignment.ok, true);

    const rawEvidence = stagingEvidenceFixture(
      setup.state.receiverVm?.vmName ?? "",
      setup.state.gpuRuntime?.runtimeName ?? "",
    );
    supervisor.setEvidence(rawEvidence);
    const signed = await collectBrokerStagingEvidence(request, context);
    assert.equal(typeof signed.hmac, "string");
    const expected = {
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      runId: String(RUN_ID),
      runAttempt: String(RUN_ATTEMPT),
      runKey: RUN_KEY,
      candidateSha: SHA_CANDIDATE,
      expectedMainSha: SHA_MAIN,
      correlationId: CORRELATION_ID,
      mode: "warm" as const,
      assignmentDigest: ASSIGNMENT_DIGEST,
      receiverVmName: setup.state.receiverVm?.vmName ?? "",
      gpuRuntimeName: setup.state.gpuRuntime?.runtimeName ?? "",
      expectedStagingJobId: STAGING_JOB_ID,
      runnerId: RUNNER_ID,
      runnerLabel: RUNNER_LABEL,
    };
    const verified = verifyStagingEvidence(signed, SIGNING_KEY, expected);
    assert.equal(verified["candidateSha"], SHA_CANDIDATE);
    assert.throws(
      () => verifyStagingEvidence({ ...signed, hmac: "0".repeat(64) }, SIGNING_KEY, expected),
      BrokerError,
    );
    assert.throws(
      () => validateStagingEvidence({ ...rawEvidence, candidateSha: SHA_MAIN }, expected),
      BrokerError,
    );
    assert.throws(
      () =>
        validateStagingEvidence(
          {
            ...rawEvidence,
            checks: [{ name: "x", status: "skipped" }],
          },
          expected,
        ),
      BrokerError,
    );
    assert.throws(
      () =>
        validateStagingEvidence(
          {
            ...rawEvidence,
            build: { expectedTargets: ["a"], actual: [] },
          },
          expected,
        ),
      BrokerError,
    );
    const afterEvidence = setup.store.read(setup.state.runKey);
    assert.ok(afterEvidence);
    assert.equal(afterEvidence.status, "evidence-ready");
    assert.equal(afterEvidence.assignmentDigest, ASSIGNMENT_DIGEST);

    const wrongRunner = parseEvidence({ runnerId: RUNNER_ID + 1 });
    await assert.rejects(() => collectBrokerStagingEvidence(wrongRunner, context), BrokerError);
    current.value = new Date(current.value.getTime() + 120_000);
    await assert.rejects(() => collectBrokerStagingEvidence(request, context), BrokerError);
  });
});

void test("Finalisasi idempoten, HMAC kompatibel finalizer-evidence, dan gagal menkarantina host", async () => {
  await withTempAsync("broker-finalize-", async (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const supervisor = makeFakeSupervisor({});
    const setup = await setupLaunchedRun(root, { current, supervisor });
    writeAssignmentEvidence(setup.config, setup.state);
    supervisor.setEvidence(
      stagingEvidenceFixture(
        setup.state.receiverVm?.vmName ?? "",
        setup.state.gpuRuntime?.runtimeName ?? "",
      ),
    );
    const context = {
      config: setup.config,
      signingKey: SIGNING_KEY,
      launcher: setup.launcher,
      supervisor: supervisor.adapter,
      store: setup.store,
      now: setup.now,
    };
    const signedStaging = await collectBrokerStagingEvidence(parseEvidence(), context);
    supervisor.setCleanup({
      ok: true,
      removed: [
        { kind: "vm", id: setup.state.receiverVm?.vmName ?? "" },
        { kind: "gpuRuntime", id: setup.state.gpuRuntime?.runtimeName ?? "" },
      ],
      discovered: [],
      residue: [],
      protectedIntact: true,
    });
    const finalized = await finalizeBroker(parseFinalize(), context);
    assert.equal(finalized.exitCode, 0);
    assert.equal(finalized.evidence.ok, true);
    assert.equal(finalized.evidence.residue.length, 0);
    assert.equal(finalized.evidence.jobId, CLEANUP_JOB_ID);
    assert.equal(finalized.evidence.runnerId, RUNNER_ID);
    const cleanupVerified = verifyBrokerCleanupEvidence(finalized.evidence, SIGNING_KEY, {
      jobId: CLEANUP_JOB_ID,
      runnerId: RUNNER_ID,
    });
    assert.equal(cleanupVerified.ok, true);
    assert.equal(setup.store.read(setup.state.runKey)?.status, "cleaned");
    assert.equal(existsSync(runLockFile(setup.config.stateRoot)), false);

    const repeat = await finalizeBroker(parseFinalize(), context);
    assert.equal(repeat.exitCode, 0);
    assert.equal(repeat.evidence.hmac, finalized.evidence.hmac);
    assert.equal(supervisor.cleanupCalls, 1);

    const workflowRoot = path.join(root, "workflow");
    mkdirSync(workflowRoot, { recursive: true });
    const cleanupFile = path.join(workflowRoot, "cleanup-evidence.json");
    const stagingFile = path.join(workflowRoot, "staging-evidence.json");
    const inventoryFile = path.join(workflowRoot, "cleanup-inventory.json");
    const finalizerFile = path.join(workflowRoot, "finalizer-evidence.json");
    writeFileSync(cleanupFile, JSON.stringify(finalized.evidence, null, 2));
    writeFileSync(stagingFile, JSON.stringify(signedStaging, null, 2));
    writeFileSync(inventoryFile, JSON.stringify(finalized.evidence.inventoryManifest.resources));
    const commonArgs = [
      "--repository",
      REPOSITORY,
      "--repository-id",
      String(REPOSITORY_ID),
      "--run-id",
      String(RUN_ID),
      "--run-attempt",
      String(RUN_ATTEMPT),
      "--expected-main-sha",
      SHA_MAIN,
      "--candidate-sha",
      SHA_CANDIDATE,
      "--correlation-id",
      CORRELATION_ID,
      "--mode",
      "warm",
      "--promotion-enabled",
      "false",
      "--job-id",
      String(CLEANUP_JOB_ID),
      "--runner-id",
      String(RUNNER_ID),
    ];
    const createResult = spawnSync(
      process.execPath,
      [
        path.join(process.cwd(), "infra", "ephemeral-staging", "scripts", "finalizer-evidence.ts"),
        "create",
        ...commonArgs,
        "--runner-removed",
        "true",
        "--cleanup-evidence",
        cleanupFile,
        "--staging-evidence",
        stagingFile,
        "--inventory",
        inventoryFile,
        "--secret-env",
        "EVIDENCE_HMAC_SECRET",
        "--output",
        finalizerFile,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, EVIDENCE_HMAC_SECRET: SIGNING_KEY },
      },
    );
    assert.equal(createResult.status, 0, createResult.stderr);
    const verifyResult = spawnSync(
      process.execPath,
      [
        path.join(process.cwd(), "infra", "ephemeral-staging", "scripts", "finalizer-evidence.ts"),
        "verify",
        ...commonArgs,
        "--finalizer-evidence",
        finalizerFile,
        "--staging-evidence",
        stagingFile,
      ],
      {
        encoding: "utf8",
        env: { ...process.env },
      },
    );
    assert.equal(verifyResult.status, 0, verifyResult.stderr);
    const verifiedFinalizer: unknown = JSON.parse(verifyResult.stdout);
    assert.equal(isRecord(verifiedFinalizer) && verifiedFinalizer["verified"], true);

    const latestCleanupJobId = CLEANUP_JOB_ID + 1;
    const secondAttempt = await finalizeBroker(
      parseFinalize({
        jobId: latestCleanupJobId,
        runnerLabel: RUNNER_LABEL,
      }),
      context,
    );
    assert.equal(secondAttempt.evidence.cleanupAttempt, 2);
    assert.equal(secondAttempt.evidence.jobId, latestCleanupJobId);
    assert.equal(supervisor.cleanupCalls, 2);

    const failRoot = path.join(root, "cleanup-fail");
    mkdirSync(failRoot, { recursive: true });
    const failSupervisor = makeFakeSupervisor({});
    const failSetup = await setupLaunchedRun(failRoot, {
      current: { value: new Date("2026-01-01T00:00:00Z") },
      supervisor: failSupervisor,
    });
    failSupervisor.setCleanup({
      ok: false,
      removed: [],
      discovered: [],
      residue: ["container:tersisa"],
      protectedIntact: true,
    });
    const failContext = {
      config: failSetup.config,
      signingKey: SIGNING_KEY,
      launcher: failSetup.launcher,
      supervisor: failSupervisor.adapter,
      store: failSetup.store,
      now: failSetup.now,
    };
    const failedPayload: BrokerCleanupEvidencePayload = {
      schemaVersion: 1,
      runId: String(RUN_ID),
      runAttempt: String(RUN_ATTEMPT),
      runKey: RUN_KEY,
      sha: SHA_CANDIDATE,
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      expectedMainSha: SHA_MAIN,
      correlationId: CORRELATION_ID,
      mode: "warm" as const,
      promotionEnabled: false,
      jobId: CLEANUP_JOB_ID,
      runnerId: RUNNER_ID,
      runnerLabel: RUNNER_LABEL,
      cleanupAttempt: 1,
      cleanedAt: new Date().toISOString(),
      ok: false,
      residue: ["container:tersisa"],
      protectedIntact: true,
      inventoryDigest: createBrokerInventoryManifest([]).digest,
      removedCount: 0,
      inventoryManifest: createBrokerInventoryManifest([]),
    };
    const signedFailure = signBrokerCleanupEvidence(failedPayload, SIGNING_KEY);
    assert.equal(typeof signedFailure.hmac, "string");
    assert.throws(() => verifyBrokerCleanupEvidence(signedFailure, SIGNING_KEY), BrokerError);
    const failed = await finalizeBroker(parseFinalize(), failContext);
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.evidence.ok, false);
    assert.deepEqual(failed.evidence.residue, ["container:tersisa"]);
    assert.equal(existsSync(path.join(failSetup.config.stateRoot, "host-quarantine.json")), true);
    await assert.rejects(
      () =>
        provisionBroker(
          parseProvision({
            runId: RUN_ID + 5,
            runKey: runKeyFor(RUN_ID + 5),
            runnerLabel: runnerLabelFor(RUN_ID + 5),
          }),
          failContext,
        ),
      /dikarantina/,
    );
    await assert.rejects(
      () => finalizeBroker(parseFinalize({ candidateSha: SHA_MAIN }), failContext),
      BrokerError,
    );
  });
});

void test("Replay finalisasi memakai bukti sukses dan menyinkronkan antrean produksi", async () => {
  await withTempAsync("broker-finalize-replay-", async (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const queueRoot = path.join(root, "queue");
    const queue = new PreviewQueueStore({ stateRoot: queueRoot, now: () => current.value });
    try {
      const reservation = queue.registerNightlyReservation({
        repositoryId: REPOSITORY_ID,
        repository: REPOSITORY,
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
        candidateSha: SHA_CANDIDATE,
        expectedMainSha: SHA_MAIN,
        now: current.value,
      });
      assert.equal(reservation.created, true);
      const candidate = queue.dequeueReservationCandidate();
      assert.ok(candidate);
      assert.equal(candidate.session.kind, "nightly");
      queue.activateNightlyProvision({
        repositoryId: REPOSITORY_ID,
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
        candidateSha: SHA_CANDIDATE,
        expectedMainSha: SHA_MAIN,
        now: current.value,
      });
      const supervisor = makeFakeSupervisor({});
      const setup = await setupLaunchedRun(root, {
        current,
        supervisor,
        configOverrides: { previewQueueRoot: queueRoot },
      });
      supervisor.setCleanup({
        ok: true,
        removed: [
          { kind: "vm", id: setup.state.receiverVm?.vmName ?? "" },
          { kind: "gpuRuntime", id: setup.state.gpuRuntime?.runtimeName ?? "" },
        ],
        discovered: [],
        residue: [],
        protectedIntact: true,
      });
      const context = {
        config: setup.config,
        signingKey: SIGNING_KEY,
        launcher: setup.launcher,
        supervisor: supervisor.adapter,
        store: setup.store,
        now: setup.now,
      };
      const originalUpdate = setup.store.update.bind(setup.store);
      setup.store.update = () => {
        throw new Error("simulasi crash sebelum state ditulis");
      };
      await assert.rejects(() => finalizeBroker(parseFinalize(), context), /simulasi crash/);
      assert.equal(supervisor.cleanupCalls, 1);
      assert.equal(setup.store.read(RUN_KEY)?.status, "launched");
      assert.equal(
        queue.getNightlyReservation(REPOSITORY_ID, RUN_ID, RUN_ATTEMPT)?.status,
        "active",
      );
      assert.equal(queue.getSession(candidate.session.id)?.status, "provisioning");
      setup.store.update = originalUpdate;

      const replayed = await finalizeBroker(parseFinalize(), context);
      assert.equal(replayed.exitCode, 0);
      assert.equal(supervisor.cleanupCalls, 1);
      assert.equal(setup.store.read(RUN_KEY)?.status, "cleaned");
      let storedReservation = queue.getNightlyReservation(REPOSITORY_ID, RUN_ID, RUN_ATTEMPT);
      assert.ok(storedReservation);
      assert.equal(storedReservation.status, "active");
      assert.equal(queue.getSession(candidate.session.id)?.status, "cleaning");

      queue.recordNightlyCleanupResult({
        repositoryId: REPOSITORY_ID,
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
        ok: false,
        residue: ["simulasi antrean belum sinkron"],
        now: current.value,
      });
      assert.equal(queue.isSlotBlocked(), true);
      const resynced = await finalizeBroker(parseFinalize(), context);
      assert.equal(resynced.evidence.hmac, replayed.evidence.hmac);
      assert.equal(supervisor.cleanupCalls, 1);
      assert.equal(queue.isSlotBlocked(), false);
      assert.equal(queue.getSession(candidate.session.id)?.status, "cleaning");
      const released = queue.releaseNightlyReservation({
        repositoryId: REPOSITORY_ID,
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
        runnerRemoved: true,
        now: current.value,
      });
      assert.equal(released.reservation.status, "released");
      const releasedReplay = await finalizeBroker(parseFinalize(), context);
      assert.equal(releasedReplay.exitCode, 0);
      assert.equal(supervisor.cleanupCalls, 1);
      assert.equal(queue.getSession(candidate.session.id)?.status, "cleaned");
      storedReservation = queue.getNightlyReservation(REPOSITORY_ID, RUN_ID, RUN_ATTEMPT);
      assert.ok(storedReservation);
      assert.equal(storedReservation.status, "released");
    } finally {
      queue.close();
    }
  });
});

void test("Adapter supervisor fail-closed dan launcher proses terpin dapat diuji", async () => {
  const adapter = createFailClosedSupervisorAdapter("host belum siap");
  assert.equal(typeof adapter.dispatch, "function");
  assert.equal(typeof adapter.collectStagingEvidence, "function");

  const root = mkdtempSync(path.join(tmpdir(), "broker-pinned-"));
  try {
    const config = makeConfig(root);
    const preflight = await adapter.preflight({
      config,
      request: parseProvision(),
      now: new Date(),
    });
    assert.equal(preflight.ok, false);
    const cleanup = await adapter.cleanup({
      config,
      request: parseFinalize(),
      state: null,
      protectedPaths: [],
    });
    assert.equal(cleanup.ok, false);
    assert.equal(cleanup.protectedIntact, false);
    const script = path.join(root, "launcher.sh");
    writeFileSync(script, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const digest = createHash("sha256").update(readFileSync(script)).digest("hex");
    const verified = verifyPinnedExecutable({ launcherPath: script, launcherSha256: digest });
    assert.equal(verified.launcherSha256, digest);
    assert.throws(
      () =>
        verifyPinnedExecutable({
          launcherPath: script,
          launcherSha256: "0".repeat(64),
        }),
      BrokerError,
    );
    const env = buildPinnedLauncherEnvironment({
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      SECRET_TOKEN: "tidak-boleh-terbawa",
      GITHUB_TOKEN: "tidak-boleh-terbawa",
    });
    assert.deepEqual(env, { PATH: "/usr/bin", SystemRoot: "C:\\Windows" });
    await assert.rejects(
      () =>
        launchPinnedProcess({
          runKey: RUN_KEY,
          runnerId: RUNNER_ID,
          runnerLabel: RUNNER_LABEL,
          jitConfig: "encoded-token",
          launcherPath: script,
          launcherSha256: "0".repeat(64),
        }),
      BrokerError,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("CLI broker membaca satu permintaan dan gagal tertutup tanpa konfigurasi", async () => {
  const stderrLines: string[] = [];
  const stdoutLines: string[] = [];
  const streams = {
    stdin: bufferStream([Buffer.from("{}", "utf8")]),
    stdout: {
      write(text: string) {
        stdoutLines.push(text);
      },
    },
    stderr: {
      write(text: string) {
        stderrLines.push(text);
      },
    },
    env: {} as NodeJS.ProcessEnv,
  };
  assert.equal(await runBrokerCli([], streams), 2);
  assert.equal(await runBrokerCli(["tidak-ada"], streams), 2);
  assert.equal(await runBrokerCli(["staging-broker", "--extra"], streams), 2);
  assert.equal(await runBrokerCli(["staging-broker"], streams), 1);
  assert.match(stderrLines.join(""), /GEMASTIK_BROKER_CONFIG/);

  await withTempAsync("broker-cli-", async (root) => {
    const config = makeConfig(root);
    const supervisor = makeFakeSupervisor({});
    const launcher = makeFakeLauncher();
    const env: NodeJS.ProcessEnv = {
      GEMASTIK_BROKER_CONFIG: path.join(root, "broker.json"),
      BROKER_SIGNING_KEY: SIGNING_KEY,
    };
    const out: string[] = [];
    const err: string[] = [];
    let stdinReads = 0;
    const text = JSON.stringify(provisionPayload()) + "\n";
    const inner = bufferStream([
      Buffer.from(text.slice(0, 31), "utf8"),
      Buffer.from(text.slice(31), "utf8"),
    ]);
    const requestStream: AsyncIterable<Buffer> = {
      async *[Symbol.asyncIterator]() {
        stdinReads += 1;
        yield* inner;
      },
    };
    const code = await runBrokerCli(["staging-broker"], {
      stdin: requestStream,
      stdout: {
        write(text: string) {
          out.push(text);
        },
      },
      stderr: {
        write(text: string) {
          err.push(text);
        },
      },
      env,
      loadConfig: () => config,
      loadAdapters: () => Promise.resolve({ launcher, supervisor: supervisor.adapter }),
    });
    assert.equal(code, 0, err.join(""));
    assert.equal(stdinReads, 1);
    const output: unknown = JSON.parse(out.join(""));
    assert.equal(isRecord(output) && output["ok"], true);
    assert.equal(isRecord(output) && output["action"], "provision");
    assert.equal(out.join("").includes("encoded-jit-config"), false);
  });
});

void test("Kunci host dilanjutkan tanpa jeda oleh owner yang sama dan tetap menolak owner lain", () =>
  withTempAsync("broker-host-lock-", (root) => {
    const current = { value: new Date("2026-01-01T00:00:00Z") };
    const first = acquireHostLock({
      stateRoot: root,
      runKey: "1001-1",
      owner: "broker:1001-1",
      ttlMs: 60_000,
      now: () => current.value,
    });
    current.value = new Date(current.value.getTime() + 1_000);
    const resumed = acquireHostLock({
      stateRoot: root,
      runKey: "1001-1",
      owner: "broker:1001-1",
      ttlMs: 60_000,
      now: () => current.value,
    });
    assert.equal(resumed.lockFile, first.lockFile);
    assert.equal(resumed.expiresAt, current.value.getTime() + 60_000);
    assert.equal(existsSync(runLockFile(root)), true);
    assert.throws(
      () =>
        acquireHostLock({
          stateRoot: root,
          runKey: "1002-1",
          owner: "broker:1002-1",
          ttlMs: 60_000,
          now: () => current.value,
        }),
      /dipegang/,
    );
    return Promise.resolve();
  }));
