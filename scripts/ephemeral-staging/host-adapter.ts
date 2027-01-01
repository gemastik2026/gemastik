import { spawn } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { verifyRunnerAssignmentEvidenceFile } from "./assignment.ts";
import type {
  BrokerLauncherAdapter,
  BrokerLauncherLaunchInput,
  BrokerSupervisorAdapter,
  BrokerSupervisorCleanupInput,
  BrokerSupervisorCleanupResult,
  BrokerSupervisorDispatchInput,
  BrokerSupervisorEvidenceInput,
  BrokerSupervisorPreflightInput,
  BrokerSupervisorPreflightResult,
} from "./broker-adapters.ts";
import {
  assertRequestMatchesConfig,
  resolveBrokerSigningKey,
  validateBrokerConfig,
} from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import { validateStagingEvidence } from "./broker-evidence.ts";
import type { BrokerInventoryResource, StagingEvidenceExpectation } from "./broker-evidence.ts";
import { BrokerError } from "./broker-request.ts";
import { ensureCacheCapacity } from "./cache.ts";
import type { DiskSpaceProbe } from "./cache.ts";
import {
  HOST_GPU_WAIT_TIMEOUT_MS,
  HOST_MIN_GPU_FREE_MEMORY_MIB,
  assertHostWorkerRunKey,
  hostWorkerPaths,
  readHostWorkerResultFile,
  readStagingSuiteResultFile,
} from "./host-worker.ts";
import {
  createReceiverLauncherAdapter,
  validateReceiverLauncherConfig,
} from "./receiver-launcher.ts";
import type { ReceiverLauncherConfig, ReceiverLauncherDependencies } from "./receiver-launcher.ts";
import type { ReceiverVmHandle, ValidationResult } from "./isolation.ts";
import {
  cancelRunLease,
  cleanupInventoryResources,
  createDockerCleanupAdapter,
  defaultCommandRunner,
  finalizeRun as runtimeFinalizeRun,
  loadRunInventory,
  waitForGpuAvailability,
} from "./runtime.ts";
import type { CleanupAdapter, CommandRunner, FinalizeRunOptions } from "./runtime.ts";
import { supervisorPreflight } from "./supervisor.ts";
import { classifyWorkerProcessRecord, readWorkerProcessRecordFile } from "./worker-process.ts";
import type { WorkerProcessRecord } from "./worker-process.ts";
import {
  atomicWriteJson,
  canonicalServerCacheRoot,
  isRecord,
  pathInside,
  readJsonFile,
  safeJoin,
  stableDigest,
} from "./util.ts";

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
const VM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const RUNTIME_RUN_ROOT_ENTRIES = new Set([
  ".ephemeral-run.json",
  "work",
  "checkout",
  "config",
  "runtime",
  "home",
  "ai-plane-home",
  "tmp",
  "deps",
  "cache",
  "quarantine",
  "cache-overlay",
  "logs",
  "bind",
  "evidence",
]);
const RECEIVER_LAUNCHER_CONFIG_DEFAULT = path.join(
  homedir(),
  ".gemastik",
  "config",
  "receiver-launcher.json",
);
const WORKER_PROCESS_GRACE_MS = 5_000;

export type WorkerPidStatus = "match" | "dead" | "other" | "unknown";

export interface WorkerSpawnOptions {
  detached: boolean;
  shell: boolean;
  windowsHide: boolean;
  stdio: ["ignore", number, number];
  env: NodeJS.ProcessEnv;
}

export interface WorkerProcessHandle {
  pid?: number | undefined;
  once(event: string, listener: (error: Error) => void): unknown;
  unref(): void;
}

export type WorkerSpawn = (
  command: string,
  args: readonly string[],
  options: WorkerSpawnOptions,
) => WorkerProcessHandle;

function defaultSpawnWorker(
  command: string,
  args: readonly string[],
  options: WorkerSpawnOptions,
): WorkerProcessHandle {
  return spawn(command, [...args], options);
}

export interface HostAdapterDependencies {
  now?: (() => Date) | undefined;
  launcher?: BrokerLauncherAdapter | undefined;
  receiverLauncherConfig?: unknown;
  receiverLauncherDependencies?: ReceiverLauncherDependencies | undefined;
  diskProbe?: DiskSpaceProbe | undefined;
  gpuProbe?: (() => string) | undefined;
  minGpuFreeMemoryMiB?: number | undefined;
  gpuWaitTimeoutMs?: number | undefined;
  gpuPollIntervalMs?: number | undefined;
  gpuSleep?: ((milliseconds: number) => void) | undefined;
  gpuNow?: (() => number) | undefined;
  commandRunner?: CommandRunner | undefined;
  spawnImpl?: WorkerSpawn | undefined;
  workerScriptPath?: string | undefined;
  cleanupAdapterFactory?:
    ((options: { runner: CommandRunner; protectedPaths: string[] }) => CleanupAdapter) | undefined;
  finalizeRuntimeRun?:
    ((options: FinalizeRunOptions) => ReturnType<typeof runtimeFinalizeRun>) | undefined;
  cancelRunLease?:
    | ((options: { stateRoot: string; runKey: string; now?: (() => Date) | undefined }) => unknown)
    | undefined;
  verifyWorkerPid?:
    ((pid: number, context: { runKey: string; stateRoot: string }) => WorkerPidStatus) | undefined;
  isProcessAlive?: ((pid: number) => boolean) | undefined;
  stopProcess?: ((pid: number) => Promise<boolean>) | undefined;
  pathExists?: ((target: string) => boolean) | undefined;
  ensureDirectory?: ((directory: string) => void) | undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asyncAdapter<Input, Output>(
  handler: (input: Input) => Output,
): (input: Input) => Promise<Output> {
  return (input) => {
    try {
      return Promise.resolve(handler(input));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
}

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error["code"];
    return typeof code === "string" ? code : null;
  }
  return null;
}

function readJsonRegularFileNoFollow(file: string, label: string): unknown {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch {
    throw new BrokerError(`${label} tidak ditemukan: ${file}`);
  }
  if (stat.isSymbolicLink()) throw new BrokerError(`${label} tidak boleh berupa symlink`);
  if (!stat.isFile()) throw new BrokerError(`${label} harus berupa berkas reguler`);
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new BrokerError(`${label} tidak boleh dapat ditulis grup atau pengguna lain`);
  }
  try {
    return readJsonFile(file);
  } catch (error) {
    throw new BrokerError(`${label} bukan JSON yang valid: ${errorMessage(error)}`);
  }
}

function resolveLauncherConfigPath(config: BrokerConfig, env: NodeJS.ProcessEnv): string {
  const configured = env["GEMASTIK_RECEIVER_LAUNCHER_CONFIG"];
  if (typeof configured === "string" && configured.length > 0) {
    if (!path.isAbsolute(configured) || /[\0\r\n]/.test(configured)) {
      throw new BrokerError("GEMASTIK_RECEIVER_LAUNCHER_CONFIG wajib berupa path absolut");
    }
    return path.normalize(configured);
  }
  const candidates = [
    path.join(config.stateRoot, "receiver-launcher.json"),
    RECEIVER_LAUNCHER_CONFIG_DEFAULT,
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new BrokerError(
    `Konfigurasi launcher penerima tidak ditemukan; diperiksa: ${candidates.join(", ")}`,
  );
}

function loadReceiverLauncherConfig(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
  dependencies: HostAdapterDependencies,
): ReceiverLauncherConfig {
  const raw =
    dependencies.receiverLauncherConfig !== undefined
      ? dependencies.receiverLauncherConfig
      : readJsonRegularFileNoFollow(
          resolveLauncherConfigPath(config, env),
          "Konfigurasi launcher penerima",
        );
  try {
    return validateReceiverLauncherConfig(raw);
  } catch (error) {
    if (error instanceof BrokerError) throw error;
    throw new BrokerError(`Konfigurasi launcher penerima tidak valid: ${errorMessage(error)}`);
  }
}

function defaultEnsureDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  accessSync(directory, constants.W_OK | constants.X_OK);
}

function scopedCommandRunner(base: CommandRunner, env: NodeJS.ProcessEnv): CommandRunner {
  const dockerHost = env["DOCKER_HOST"];
  if (typeof dockerHost !== "string" || !dockerHost.startsWith("unix:///")) return base;
  return {
    run(command, args, options = {}) {
      return base.run(command, args, {
        ...options,
        env: { ...(options.env ?? {}), DOCKER_HOST: options.env?.["DOCKER_HOST"] ?? dockerHost },
      });
    },
  };
}

function createPreflight(
  dependencies: HostAdapterDependencies,
): NonNullable<BrokerSupervisorAdapter["preflight"]> {
  return asyncAdapter((input: BrokerSupervisorPreflightInput): BrokerSupervisorPreflightResult => {
    const errors: string[] = [];
    const config = input.config;
    try {
      validateBrokerConfig(config);
    } catch (error) {
      errors.push(`Konfigurasi broker tidak valid: ${errorMessage(error)}`);
    }
    try {
      assertRequestMatchesConfig(input.request, config);
    } catch (error) {
      errors.push(errorMessage(error));
    }
    const ensureDir = dependencies.ensureDirectory ?? defaultEnsureDirectory;
    for (const directory of [config.stateRoot, config.workRoot]) {
      try {
        ensureDir(directory);
      } catch (error) {
        errors.push(
          `Direktori ${directory} tidak dapat dibuat atau ditulis: ${errorMessage(error)}`,
        );
      }
    }
    const pathExists = dependencies.pathExists ?? ((target: string) => existsSync(target));
    if (!pathExists(config.controllerRoot)) {
      errors.push(`Direktori pengendali tepercaya tidak tersedia: ${config.controllerRoot}`);
    }
    const modelStorageRoot = config.modelStorageRoot ?? "/mnt/model-storage";
    const cacheRoot =
      config.cacheRoot ??
      (modelStorageRoot === "/mnt/model-storage"
        ? canonicalServerCacheRoot(typeof process.getuid === "function" ? process.getuid() : 1004)
        : path.join(modelStorageRoot, "ci-cache"));
    try {
      const preflight = supervisorPreflight({
        cacheRoot,
        modelStorageRoot,
        mode: input.request.mode,
        stateRoot: config.stateRoot,
        ...(dependencies.diskProbe ? { probe: dependencies.diskProbe } : {}),
      });
      for (const entry of preflight.errors) errors.push(entry);
      if (preflight.hostQuarantine) {
        errors.push(
          `Host dikarantina sejak ${preflight.hostQuarantine.quarantinedAt}: ${preflight.hostQuarantine.reason}`,
        );
      }
      if (input.request.mode === "cold") {
        const capacity = ensureCacheCapacity({
          cacheRoot,
          modelStorageRoot,
          mode: "cold",
          ...(dependencies.diskProbe ? { probe: dependencies.diskProbe } : {}),
        });
        if (!capacity.ok) {
          errors.push(capacity.reason ?? "Ruang disk model tidak mencukupi");
        }
      }
    } catch (error) {
      errors.push(`Preflight kapasitas supervisor gagal: ${errorMessage(error)}`);
    }
    try {
      const gpu = waitForGpuAvailability({
        requiredDeviceIds: config.gpuDevices,
        minFreeMemoryMiB: dependencies.minGpuFreeMemoryMiB ?? HOST_MIN_GPU_FREE_MEMORY_MIB,
        waitTimeoutMs: dependencies.gpuWaitTimeoutMs ?? HOST_GPU_WAIT_TIMEOUT_MS,
        pollIntervalMs: dependencies.gpuPollIntervalMs ?? 5_000,
        ...(dependencies.gpuProbe ? { probe: dependencies.gpuProbe } : {}),
        ...(dependencies.gpuSleep ? { sleep: dependencies.gpuSleep } : {}),
        now: dependencies.gpuNow ?? (() => Date.now()),
      });
      if (!gpu.ok) errors.push(gpu.reason ?? "GPU yang diminta tidak tersedia");
    } catch (error) {
      errors.push(`Preflight GPU gagal: ${errorMessage(error)}`);
    }
    for (const protectedPath of config.protectedPaths) {
      if (!pathExists(protectedPath)) {
        errors.push(`Path produksi terlindungi tidak tersedia: ${protectedPath}`);
      }
    }
    try {
      const runner = dependencies.commandRunner ?? defaultCommandRunner;
      const info = runner.run(
        "docker",
        ["info", "--format", "{{range .SecurityOptions}}{{println .}}{{end}}"],
        { timeoutMs: 15_000 },
      );
      if (info.error || info.status !== 0) {
        errors.push(
          `Verifikasi Docker rootless gagal: ${info.error ?? `kode ${String(info.status ?? "tidak diketahui")}`}`,
        );
      } else {
        const options = info.stdout
          .split(/\r?\n/)
          .map((entry) => entry.trim())
          .filter(Boolean);
        if (!options.includes("name=rootless")) {
          errors.push("Docker staging wajib rootless");
        }
      }
    } catch (error) {
      errors.push(`Verifikasi Docker rootless gagal: ${errorMessage(error)}`);
    }
    const unique = [...new Set(errors.filter((entry) => entry.length > 0))];
    return {
      ok: unique.length === 0,
      errors: unique,
    };
  });
}

function buildWorkerEnvironment(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
  paths: { runDir: string },
): { env: NodeJS.ProcessEnv; configPath: string } {
  resolveBrokerSigningKey(config, env);
  const workerEnv: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "SystemRoot", "HOME", "TMPDIR", "TEMP", "TMP"]) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) workerEnv[key] = value;
  }
  const configuredPath = env["GEMASTIK_BROKER_CONFIG"];
  let configPath: string;
  if (typeof configuredPath === "string" && configuredPath.length > 0) {
    if (!path.isAbsolute(configuredPath)) {
      throw new BrokerError("GEMASTIK_BROKER_CONFIG wajib berupa path absolut");
    }
    configPath = path.normalize(configuredPath);
  } else {
    configPath = path.join(paths.runDir, "worker-config.json");
    atomicWriteJson(configPath, config, 0o600);
  }
  workerEnv["GEMASTIK_BROKER_CONFIG"] = configPath;
  if (config.signingKeyEnv !== null) {
    const value = env[config.signingKeyEnv];
    if (typeof value !== "string" || value.length === 0) {
      throw new BrokerError(`Variabel lingkungan ${config.signingKeyEnv} wajib berisi kunci`);
    }
    workerEnv[config.signingKeyEnv] = value;
  }
  for (const key of [
    "PUBLIC_VERIFIER_TOKEN_FILE",
    "GEMASTIK_VERIFIER_APP_FILE",
    "GEMASTIK_GITHUB_API_URL",
    "GEMASTIK_RUNTIME_GID",
    "STAGING_OLLAMA_HOST_IP",
    "DOCKER_HOST",
  ]) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) workerEnv[key] = value;
  }
  return { env: workerEnv, configPath };
}

function appendWorkerLog(paths: { workerLogFile: string }, text: string): void {
  try {
    const message = text.endsWith("\n") ? text : `${text}\n`;
    appendFileSync(paths.workerLogFile, message, { encoding: "utf8", mode: 0o600 });
  } catch {
    void 0;
  }
}

function createDispatch(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
  dependencies: HostAdapterDependencies,
): NonNullable<BrokerSupervisorAdapter["dispatch"]> {
  const now = dependencies.now ?? (() => new Date());
  return asyncAdapter((input: BrokerSupervisorDispatchInput): { handle: string } => {
    const runKey = assertHostWorkerRunKey(input.state.runKey);
    if (!input.state.receiverVm || !input.state.gpuRuntime) {
      throw new BrokerError("State broker belum mengikat VM penerima dan runtime GPU");
    }
    if (
      input.provisioning.runKey !== runKey ||
      input.provisioning.receiverVmName !== input.receiverVm.vmName ||
      input.state.receiverVm.vmName !== input.receiverVm.vmName ||
      input.provisioning.receiverVmId !== input.state.receiverVm.vmId ||
      input.state.gpuRuntime.runtimeName !== input.gpuRuntime.runtimeName
    ) {
      throw new BrokerError("Identitas dispatch supervisor tidak cocok dengan state broker");
    }
    const paths = hostWorkerPaths(config.stateRoot, runKey);
    mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
    const { env: workerEnv } = buildWorkerEnvironment(config, env, paths);
    const workerScript =
      dependencies.workerScriptPath ?? fileURLToPath(new URL("./host-worker.ts", import.meta.url));
    if (!path.isAbsolute(workerScript)) {
      throw new BrokerError("Path worker host wajib absolut");
    }
    const nodeFlags = process.allowedNodeEnvironmentFlags.has("--experimental-strip-types")
      ? ["--experimental-strip-types"]
      : [];
    const args = [
      ...nodeFlags,
      workerScript,
      "--run-key",
      runKey,
      "--state-root",
      config.stateRoot,
    ];
    appendWorkerLog(paths, `[host-dispatch] mulai ${runKey} pada ${now().toISOString()}`);
    const logFd = openSync(paths.workerLogFile, "a", 0o600);
    let child: WorkerProcessHandle;
    try {
      const spawnImpl = dependencies.spawnImpl ?? defaultSpawnWorker;
      const stdio: ["ignore", number, number] = ["ignore", logFd, logFd];
      child = spawnImpl(process.execPath, args, {
        detached: true,
        shell: false,
        windowsHide: true,
        stdio,
        env: workerEnv,
      });
    } catch (error) {
      closeSync(logFd);
      throw new BrokerError(`Worker host gagal dijalankan: ${errorMessage(error)}`);
    }
    closeSync(logFd);
    try {
      child.once("error", (error: Error) => {
        appendWorkerLog(paths, `[host-dispatch] worker error: ${error.message}`);
      });
    } catch {
      void 0;
    }
    try {
      child.unref();
    } catch {
      void 0;
    }
    const pid = typeof child.pid === "number" ? child.pid : "started";
    return { handle: `host-worker:${runKey}:${String(pid)}` };
  });
}

function createCollectStagingEvidence(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
): NonNullable<BrokerSupervisorAdapter["collectStagingEvidence"]> {
  return asyncAdapter((input: BrokerSupervisorEvidenceInput): unknown => {
    const state = input.state;
    if (!state.receiverVm || !state.gpuRuntime) {
      throw new BrokerError("State broker belum mengikat VM penerima dan runtime GPU");
    }
    const signingKey = resolveBrokerSigningKey(config, env);
    const assignment = verifyRunnerAssignmentEvidenceFile({
      stateRoot: config.stateRoot,
      runKey: input.request.runKey,
      signingKey,
      expected: {
        runId: String(input.request.runId),
        runAttempt: String(input.request.runAttempt),
        mainSha: input.request.expectedMainSha,
        candidateSha: input.request.candidateSha,
      },
    });
    if (!assignment.ok || !assignment.payload) {
      throw new BrokerError(`Bukti penugasan runner tidak valid: ${assignment.errors.join("; ")}`);
    }
    const assignmentPayload = assignment.payload;
    if (
      assignmentPayload.runKey !== state.runKey ||
      assignmentPayload.repositoryId !== state.repositoryId ||
      assignmentPayload.repositoryFullName !== state.repository ||
      assignmentPayload.workflowPath !== config.workflowPath ||
      assignmentPayload.jobName !== config.stagingJobName ||
      assignmentPayload.jobId !== state.stagingJobId ||
      assignmentPayload.runnerId !== state.runnerId ||
      assignmentPayload.runnerName !== `gemastik-${state.runnerLabel}` ||
      assignmentPayload.runnerLabel !== state.runnerLabel ||
      assignmentPayload.receiverVmName !== state.receiverVm.vmName ||
      assignmentPayload.receiverVmId !== state.receiverVm.vmId ||
      assignmentPayload.gpuRuntimeName !== state.gpuRuntime.runtimeName
    ) {
      throw new BrokerError("Bukti penugasan runner tidak cocok dengan identitas state broker");
    }
    const workerResult = readHostWorkerResultFile(config.stateRoot, state.runKey);
    if (!workerResult) {
      throw new BrokerError("Hasil worker host belum tersedia");
    }
    if (workerResult.result !== "success" || workerResult.status !== "success") {
      throw new BrokerError(
        `Worker host gagal: ${workerResult.error ?? "tanpa bukti keberhasilan"}`,
      );
    }
    if (
      workerResult.runKey !== state.runKey ||
      workerResult.jobId !== state.stagingJobId ||
      workerResult.candidateSha !== state.candidateSha ||
      workerResult.assignmentDigest !== assignmentPayload.assignmentDigest
    ) {
      throw new BrokerError("Hasil worker host tidak cocok dengan identitas run dan penugasan");
    }
    const rawEvidence = readStagingSuiteResultFile(config.stateRoot, state.runKey);
    if (workerResult.evidenceDigest === null) {
      throw new BrokerError("Digest bukti suite tidak tercatat pada hasil worker");
    }
    if (workerResult.evidenceDigest !== stableDigest(rawEvidence)) {
      throw new BrokerError("Digest bukti suite tidak cocok dengan hasil worker");
    }
    const expectation: StagingEvidenceExpectation = {
      repository: input.request.repository,
      repositoryId: input.request.repositoryId,
      runId: String(input.request.runId),
      runAttempt: String(input.request.runAttempt),
      runKey: input.request.runKey,
      candidateSha: input.request.candidateSha,
      expectedMainSha: input.request.expectedMainSha,
      correlationId: input.request.correlationId,
      mode: input.request.mode,
      assignmentDigest: assignmentPayload.assignmentDigest,
      receiverVmName: state.receiverVm.vmName,
      gpuRuntimeName: state.gpuRuntime.runtimeName,
      expectedStagingJobId: state.stagingJobId,
      runnerId: state.runnerId,
      runnerLabel: state.runnerLabel,
    };
    validateStagingEvidence(rawEvidence, expectation);
    return rawEvidence;
  });
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function defaultVerifyWorkerPid(
  pid: number,
  context: { runKey: string; stateRoot: string },
): WorkerPidStatus {
  if (!defaultIsProcessAlive(pid)) return "dead";
  if (pid === process.pid) return "other";
  if (process.platform !== "linux") return "unknown";
  try {
    const cmdline = readFileSync(`/proc/${String(pid)}/cmdline`, "utf8");
    if (
      !cmdline.includes("host-worker") ||
      !cmdline.includes(context.runKey) ||
      !cmdline.includes(path.resolve(context.stateRoot))
    ) {
      return "other";
    }
    return "match";
  } catch {
    return defaultIsProcessAlive(pid) ? "unknown" : "dead";
  }
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!defaultIsProcessAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
  }
}

async function defaultStopProcess(pid: number): Promise<boolean> {
  if (pid === process.pid) return false;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      void 0;
    }
  }
  if (await waitForProcessExit(pid, WORKER_PROCESS_GRACE_MS)) return true;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      void 0;
    }
  }
  return await waitForProcessExit(pid, 1_000);
}

function addResource(
  list: BrokerInventoryResource[],
  seen: Set<string>,
  kind: string,
  id: string,
): void {
  const key = `${kind}\u0000${id}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ kind, id });
}

function parseRemovedResource(entry: string): BrokerInventoryResource | null {
  const index = entry.indexOf(":");
  if (index <= 0) return null;
  const kind = entry.slice(0, index);
  const id = entry.slice(index + 1);
  if (!kind || !id) return null;
  return { kind, id };
}

async function stopWorkerProcess(options: {
  config: BrokerConfig;
  runKey: string;
  paths: ReturnType<typeof hostWorkerPaths>;
  dependencies: HostAdapterDependencies;
  discovered: BrokerInventoryResource[];
  discoveredSeen: Set<string>;
  removed: BrokerInventoryResource[];
  removedSeen: Set<string>;
  residue: string[];
}): Promise<void> {
  const { paths, dependencies, residue } = options;
  let keepFiles = false;
  const records = new Map<number, WorkerProcessRecord>();
  for (const file of [paths.workerPidFile, paths.workerLockFile]) {
    if (!existsSync(file)) continue;
    const record = readWorkerProcessRecordFile(file);
    if (record === null) {
      keepFiles = true;
      residue.push(`worker-lock:${path.basename(file)}:tidak valid`);
      continue;
    }
    const existing = records.get(record.pid);
    if (!existing || record.schemaVersion > existing.schemaVersion) {
      records.set(record.pid, record);
    }
  }
  if (records.size === 0 && !keepFiles) {
    for (const file of [paths.workerPidFile, paths.workerLockFile]) {
      if (existsSync(file)) rmSync(file, { force: true });
    }
    return;
  }
  const verify = dependencies.verifyWorkerPid ?? defaultVerifyWorkerPid;
  const stop = dependencies.stopProcess ?? defaultStopProcess;
  for (const [pid, record] of records) {
    if (pid <= 0 || pid === process.pid) {
      keepFiles = true;
      residue.push(`worker:${String(pid)}:PID tidak valid`);
      continue;
    }
    if (record.schemaVersion === 2 && (record.bootId !== null || record.startTimeTicks !== null)) {
      const identityStatus = classifyWorkerProcessRecord(record);
      if (identityStatus === "dead" || identityStatus === "reused") continue;
      if (identityStatus === "unknown") {
        keepFiles = true;
        residue.push(`worker:${String(pid)}:proses tidak dapat diverifikasi`);
        continue;
      }
    }
    const status = verify(pid, { runKey: options.runKey, stateRoot: options.config.stateRoot });
    if (status === "dead" || status === "other") continue;
    if (status === "unknown") {
      keepFiles = true;
      residue.push(`worker:${String(pid)}:proses tidak dapat diverifikasi`);
      continue;
    }
    addResource(options.discovered, options.discoveredSeen, "process", String(pid));
    let stopped = false;
    try {
      stopped = await stop(pid);
    } catch {
      stopped = false;
    }
    if (stopped) {
      addResource(options.removed, options.removedSeen, "process", String(pid));
    } else {
      keepFiles = true;
      residue.push(`worker:${String(pid)}:tidak berhenti`);
    }
  }
  if (!keepFiles) {
    for (const file of [paths.workerPidFile, paths.workerLockFile]) {
      if (existsSync(file)) rmSync(file, { force: true });
    }
  }
}

function expectedVmRunDir(
  launcherConfig: ReceiverLauncherConfig,
  runKey: string,
  vmName: string,
): { runBase: string; runDir: string } {
  const runBase = safeJoin(launcherConfig.workRoot, runKey);
  const runDir = safeJoin(runBase, vmName);
  if (!VM_NAME_PATTERN.test(vmName)) {
    throw new BrokerError(`Nama VM penerima tidak valid: ${vmName}`);
  }
  if (!pathInside(runBase, runDir) || path.resolve(runDir) === path.resolve(runBase)) {
    throw new BrokerError("Direktori VM penerima di luar ruang run launcher");
  }
  return { runBase, runDir };
}

function parseVmHandleFromMetadata(
  raw: unknown,
  runKey: string,
  vmName: string,
): ReceiverVmHandle | null {
  if (!isRecord(raw)) return null;
  if (raw["runKey"] !== runKey || raw["vmName"] !== vmName) return null;
  const vmId = raw["vmId"];
  const runnerLabel = raw["runnerLabel"];
  const nonce = raw["nonce"];
  if (
    typeof vmId !== "string" ||
    vmId.length === 0 ||
    typeof runnerLabel !== "string" ||
    runnerLabel.length === 0 ||
    typeof nonce !== "string" ||
    nonce.length === 0
  ) {
    return null;
  }
  return { vmName, vmId, runnerLabel, nonce };
}

function collectVmHandles(options: {
  state: BrokerSupervisorCleanupInput["state"];
  launcherConfig: ReceiverLauncherConfig;
  runKey: string;
  discovered: BrokerInventoryResource[];
  discoveredSeen: Set<string>;
  residue: string[];
}): ReceiverVmHandle[] {
  const handles = new Map<string, ReceiverVmHandle>();
  const runBase = safeJoin(options.launcherConfig.workRoot, options.runKey);
  if (existsSync(runBase)) {
    let stat: ReturnType<typeof lstatSync> | null = null;
    try {
      stat = lstatSync(runBase);
    } catch (error) {
      options.residue.push(`launcher-run-dir:${errorMessage(error)}`);
    }
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
      options.residue.push(`launcher-run-dir:${runBase}:tidak valid`);
    } else if (stat) {
      let entries: string[] = [];
      try {
        entries = readdirSync(runBase).sort();
      } catch (error) {
        options.residue.push(`launcher-run-dir:${errorMessage(error)}`);
      }
      for (const entry of entries) {
        if (RUNTIME_RUN_ROOT_ENTRIES.has(entry)) continue;
        if (!VM_NAME_PATTERN.test(entry)) {
          options.residue.push(`launcher-run-dir:entri tidak dikenal:${entry}`);
          continue;
        }
        const metadataPath = path.join(runBase, entry, "metadata.json");
        if (!existsSync(metadataPath)) continue;
        let raw: unknown;
        try {
          raw = readJsonFile(metadataPath);
        } catch {
          options.residue.push(`vm-metadata:${entry}:tidak dapat dibaca`);
          continue;
        }
        const handle = parseVmHandleFromMetadata(raw, options.runKey, entry);
        if (!handle) {
          options.residue.push(`vm-metadata:${entry}:isinya tidak valid`);
          continue;
        }
        handles.set(entry, handle);
      }
    }
  }
  if (options.state?.receiverVm) {
    const stateVm = options.state.receiverVm;
    if (VM_NAME_PATTERN.test(stateVm.vmName)) {
      let runDirExists = false;
      try {
        const dirs = expectedVmRunDir(options.launcherConfig, options.runKey, stateVm.vmName);
        runDirExists = existsSync(dirs.runDir);
      } catch (error) {
        options.residue.push(`vm:${stateVm.vmName}:${errorMessage(error)}`);
      }
      if (runDirExists && !handles.has(stateVm.vmName)) {
        handles.set(stateVm.vmName, {
          vmName: stateVm.vmName,
          vmId: stateVm.vmId,
          runnerLabel: stateVm.runnerLabel,
          nonce: stateVm.nonce,
        });
      } else if (handles.has(stateVm.vmName)) {
        const existing = handles.get(stateVm.vmName);
        if (
          existing &&
          (existing.vmId !== stateVm.vmId ||
            existing.runnerLabel !== stateVm.runnerLabel ||
            existing.nonce !== stateVm.nonce)
        ) {
          options.residue.push(`vm:${stateVm.vmName}:metadata tidak cocok dengan state`);
        }
      }
    } else {
      options.residue.push(`vm:${stateVm.vmName}:nama tidak valid`);
    }
  }
  for (const handle of handles.values()) {
    addResource(options.discovered, options.discoveredSeen, "vm", handle.vmName);
  }
  return [...handles.values()];
}

function cleanupVmFallback(options: {
  handle: ReceiverVmHandle;
  runKey: string;
  launcherConfig: ReceiverLauncherConfig;
  dependencies: HostAdapterDependencies;
}): ValidationResult {
  const isAlive = options.dependencies.isProcessAlive ?? defaultIsProcessAlive;
  try {
    const { runDir } = expectedVmRunDir(
      options.launcherConfig,
      options.runKey,
      options.handle.vmName,
    );
    if (!existsSync(runDir)) return { ok: true, errors: [] };
    const stat = lstatSync(runDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, errors: ["Direktori VM penerima tidak valid"] };
    }
    const metadataPath = path.join(runDir, "metadata.json");
    if (!existsSync(metadataPath)) {
      return {
        ok: false,
        errors: ["Metadata VM penerima tidak tersedia untuk pembersihan fallback"],
      };
    }
    let raw: unknown;
    try {
      raw = readJsonFile(metadataPath);
    } catch {
      return { ok: false, errors: ["Metadata VM penerima tidak dapat dibaca"] };
    }
    if (!isRecord(raw)) return { ok: false, errors: ["Metadata VM penerima tidak valid"] };
    const pid = raw["pid"];
    const overlayPath = raw["overlayPath"];
    const jitSocketPath = raw["jitSocketPath"];
    const cgroupPath = raw["cgroupPath"];
    const expectedOverlay = path.join(runDir, "overlay.qcow2");
    const expectedJitSocket = path.join(runDir, "j.sock");
    let expectedCgroup: string;
    try {
      expectedCgroup = safeJoin(options.launcherConfig.cgroupRoot, options.handle.vmName);
    } catch (error) {
      return { ok: false, errors: [`Path cgroup tidak valid: ${errorMessage(error)}`] };
    }
    if (
      raw["runKey"] !== options.runKey ||
      raw["vmName"] !== options.handle.vmName ||
      raw["vmId"] !== options.handle.vmId ||
      raw["runnerLabel"] !== options.handle.runnerLabel ||
      raw["nonce"] !== options.handle.nonce ||
      typeof pid !== "number" ||
      !Number.isInteger(pid) ||
      pid <= 0 ||
      overlayPath !== expectedOverlay ||
      jitSocketPath !== expectedJitSocket ||
      cgroupPath !== expectedCgroup
    ) {
      return { ok: false, errors: ["Metadata VM penerima tidak cocok untuk pembersihan fallback"] };
    }
    if (pid === process.pid) {
      return { ok: false, errors: ["PID metadata menunjuk proses broker sendiri"] };
    }
    if (isAlive(pid)) {
      return { ok: false, errors: ["QEMU masih berjalan; pembersihan fallback ditolak"] };
    }
    if (existsSync(expectedCgroup)) {
      try {
        rmdirSync(expectedCgroup);
      } catch (error) {
        return { ok: false, errors: [`Gagal membersihkan cgroup: ${errorMessage(error)}`] };
      }
    }
    try {
      rmSync(runDir, { recursive: true, force: true });
    } catch (error) {
      return { ok: false, errors: [`Gagal menghapus direktori VM: ${errorMessage(error)}`] };
    }
    if (existsSync(runDir)) {
      return { ok: false, errors: ["Direktori VM penerima masih tersisa"] };
    }
    return { ok: true, errors: [] };
  } catch (error) {
    return { ok: false, errors: [errorMessage(error)] };
  }
}

function createCleanup(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
  dependencies: HostAdapterDependencies,
  launcher: BrokerLauncherAdapter,
  launcherConfig: ReceiverLauncherConfig,
): NonNullable<BrokerSupervisorAdapter["cleanup"]> {
  const now = dependencies.now ?? (() => new Date());
  const pathExists = dependencies.pathExists ?? ((target: string) => existsSync(target));
  return async (input: BrokerSupervisorCleanupInput): Promise<BrokerSupervisorCleanupResult> => {
    const runKey = assertHostWorkerRunKey(input.state?.runKey ?? input.request.runKey);
    if (!RUN_KEY_PATTERN.test(runKey)) throw new BrokerError("runKey cleanup tidak valid");
    const paths = hostWorkerPaths(config.stateRoot, runKey);
    const protectedPaths = [...new Set(input.protectedPaths.map((entry) => path.resolve(entry)))];
    const removed: BrokerInventoryResource[] = [];
    const removedSeen = new Set<string>();
    const discovered: BrokerInventoryResource[] = [];
    const discoveredSeen = new Set<string>();
    const residue: string[] = [];
    const pushResidue = (message: string): void => {
      const text = message.trim();
      if (text.length > 0) residue.push(text);
    };

    await stopWorkerProcess({
      config,
      runKey,
      paths,
      dependencies,
      discovered,
      discoveredSeen,
      removed,
      removedSeen,
      residue,
    });

    const handles = collectVmHandles({
      state: input.state,
      launcherConfig,
      runKey,
      discovered,
      discoveredSeen,
      residue,
    });
    for (const handle of handles) {
      let destroyResult: ValidationResult;
      try {
        destroyResult = await launcher.destroy(handle, runKey);
      } catch (error) {
        destroyResult = { ok: false, errors: [errorMessage(error)] };
      }
      const { runBase, runDir } = expectedVmRunDir(launcherConfig, runKey, handle.vmName);
      let cleaned = destroyResult.ok && !existsSync(runDir);
      let errors = [...destroyResult.errors];
      if (!cleaned) {
        const fallback = cleanupVmFallback({
          handle,
          runKey,
          launcherConfig,
          dependencies,
        });
        if (fallback.ok) {
          cleaned = true;
        } else {
          errors = [...errors, ...fallback.errors];
        }
      }
      if (cleaned) {
        addResource(removed, removedSeen, "vm", handle.vmName);
      } else {
        pushResidue(`vm:${handle.vmName}:${errors.join("; ") || "gagal dimusnahkan"}`);
      }
      if (existsSync(runBase)) {
        try {
          const entries = readdirSync(runBase);
          if (entries.length === 0) rmdirSync(runBase);
        } catch {
          void 0;
        }
      }
    }
    const launcherRunBase = safeJoin(launcherConfig.workRoot, runKey);
    if (existsSync(launcherRunBase)) {
      try {
        const entries = readdirSync(launcherRunBase);
        if (entries.length === 0) {
          rmdirSync(launcherRunBase);
        } else {
          for (const entry of entries) {
            if (RUNTIME_RUN_ROOT_ENTRIES.has(entry)) continue;
            pushResidue(`vm-dir:${entry}:masih tersisa`);
          }
        }
      } catch (error) {
        pushResidue(`vm-dir:${errorMessage(error)}`);
      }
    }

    const commandRunner = dependencies.commandRunner ?? defaultCommandRunner;
    const adapter =
      dependencies.cleanupAdapterFactory?.({
        runner: commandRunner,
        protectedPaths,
      }) ??
      createDockerCleanupAdapter({
        runner: commandRunner,
        protectedPaths,
      });
    const inventoryFile = path.join(paths.runDir, "inventory.json");
    const hasInventory = existsSync(inventoryFile);
    const runRoot = safeJoin(config.workRoot, runKey);
    const applyRuntimeCleanup = (cleanup: { removed: string[]; residue: string[] }): void => {
      for (const entry of cleanup.removed) {
        const resource = parseRemovedResource(entry);
        if (resource) {
          addResource(removed, removedSeen, resource.kind, resource.id);
        }
      }
      for (const entry of cleanup.residue) pushResidue(entry);
    };
    if (hasInventory) {
      let runtimeFinalized = false;
      let signingKey: string | null = null;
      try {
        signingKey = resolveBrokerSigningKey(config, env);
      } catch {
        signingKey = null;
      }
      if (signingKey !== null) {
        try {
          const finalize = dependencies.finalizeRuntimeRun ?? runtimeFinalizeRun;
          const result = finalize({
            stateRoot: config.stateRoot,
            runKey,
            signingKey,
            adapter,
            protectedPaths,
            now,
          });
          applyRuntimeCleanup(result.cleanup);
          runtimeFinalized = true;
        } catch {
          runtimeFinalized = false;
        }
      }
      if (!runtimeFinalized) {
        try {
          const inventory = loadRunInventory(config.stateRoot, runKey);
          if (!inventory) throw new BrokerError("Inventaris run tidak ditemukan");
          const cleanup = cleanupInventoryResources({
            inventory,
            adapter,
            protectedPaths,
            now,
          });
          applyRuntimeCleanup(cleanup);
        } catch (error) {
          pushResidue(`runtime-cleanup:${errorMessage(error)}`);
        }
      }
    } else {
      try {
        const resources = adapter.listRunResources?.(runKey) ?? [];
        for (const resource of resources) {
          addResource(discovered, discoveredSeen, resource.kind, resource.id);
          let cleaned = false;
          if (resource.kind === "container") {
            cleaned = adapter.removeContainer?.(resource.id) ?? false;
          } else if (resource.kind === "network") {
            cleaned = adapter.removeNetwork?.(resource.id) ?? false;
          } else if (resource.kind === "volume") {
            cleaned = adapter.removeVolume?.(resource.id) ?? false;
          } else if (resource.kind === "image") {
            cleaned = adapter.removeImage?.(resource.id) ?? false;
          } else if (resource.kind === "builder") {
            cleaned = adapter.removeBuilder?.(resource.id) ?? false;
          } else if (resource.kind === "composeProject") {
            cleaned = adapter.removeComposeProject?.(resource.id) ?? false;
          }
          if (cleaned) {
            addResource(removed, removedSeen, resource.kind, resource.id);
          } else {
            pushResidue(`${resource.kind}:${resource.id}:residu docker`);
          }
        }
      } catch (error) {
        pushResidue(`docker-scan:${errorMessage(error)}`);
      }
      if (adapter.prepareRunRootDeletion) {
        try {
          adapter.prepareRunRootDeletion({ runRoot, runKey, protectedPaths });
        } catch (error) {
          pushResidue(`rootless-bind:${runRoot}: ${errorMessage(error)}`);
        }
      }
    }

    if (typeof adapter.removeRunImages === "function") {
      try {
        const imageCleanup = adapter.removeRunImages(runKey);
        for (const reference of imageCleanup.removed) {
          addResource(discovered, discoveredSeen, "image", reference);
          addResource(removed, removedSeen, "image", reference);
        }
        for (const entry of imageCleanup.residue) pushResidue(entry);
      } catch (error) {
        pushResidue(`image-cleanup:${errorMessage(error)}`);
      }
    }

    if (existsSync(paths.candidateStageDir)) {
      if (
        pathInside(paths.runDir, paths.candidateStageDir) &&
        path.resolve(paths.candidateStageDir) !== path.resolve(paths.runDir)
      ) {
        addResource(discovered, discoveredSeen, "directory", paths.candidateStageDir);
        try {
          rmSync(paths.candidateStageDir, { recursive: true, force: true });
          if (existsSync(paths.candidateStageDir)) {
            pushResidue(`directory:${paths.candidateStageDir}:masih tersisa`);
          } else {
            addResource(removed, removedSeen, "directory", paths.candidateStageDir);
          }
        } catch (error) {
          pushResidue(`directory:${paths.candidateStageDir}:${errorMessage(error)}`);
        }
      } else {
        pushResidue(`directory:${paths.candidateStageDir}:di luar ruang run`);
      }
    }

    if (!residue.some((entry) => entry.startsWith("rootless-bind:")) && existsSync(runRoot)) {
      if (
        pathInside(config.workRoot, runRoot) &&
        path.resolve(runRoot) !== path.resolve(config.workRoot)
      ) {
        addResource(discovered, discoveredSeen, "directory", runRoot);
        try {
          rmSync(runRoot, { recursive: true, force: true });
          if (existsSync(runRoot)) {
            pushResidue(`directory:${runRoot}:masih tersisa`);
          } else {
            addResource(removed, removedSeen, "directory", runRoot);
          }
        } catch (error) {
          pushResidue(`directory:${runRoot}:${errorMessage(error)}`);
        }
      } else {
        pushResidue(`directory:${runRoot}:di luar ruang kerja`);
      }
    }

    const resultsDir = path.join(config.stateRoot, "results");
    if (existsSync(paths.guestResultFile)) {
      if (
        pathInside(resultsDir, paths.guestResultFile) &&
        path.resolve(paths.guestResultFile) !== path.resolve(resultsDir)
      ) {
        addResource(discovered, discoveredSeen, "file", paths.guestResultFile);
        try {
          rmSync(paths.guestResultFile, { force: true });
          if (existsSync(paths.guestResultFile)) {
            pushResidue(`file:${paths.guestResultFile}:masih tersisa`);
          } else {
            addResource(removed, removedSeen, "file", paths.guestResultFile);
          }
        } catch (error) {
          pushResidue(`file:${paths.guestResultFile}:${errorMessage(error)}`);
        }
      } else {
        pushResidue(`file:${paths.guestResultFile}:di luar ruang hasil`);
      }
    }

    if (existsSync(inventoryFile)) {
      try {
        const cancel = dependencies.cancelRunLease ?? cancelRunLease;
        cancel({ stateRoot: config.stateRoot, runKey, now });
      } catch (error) {
        pushResidue(`lease:${errorMessage(error)}`);
      }
    }

    const protectedIntact = protectedPaths.every((entry) => pathExists(entry));
    if (!protectedIntact) pushResidue("protected-path:berubah");
    const uniqueResidue = [...new Set(residue)];
    return {
      ok: uniqueResidue.length === 0 && protectedIntact,
      removed,
      discovered,
      residue: uniqueResidue,
      protectedIntact,
    };
  };
}

export function createBrokerAdapter(input: {
  config: BrokerConfig;
  env: NodeJS.ProcessEnv;
  dependencies?: HostAdapterDependencies | undefined;
}): {
  launcher: BrokerLauncherAdapter;
  supervisor: BrokerSupervisorAdapter;
} {
  const { config, env } = input;
  const rawDependencies = input.dependencies ?? {};
  const dependencies: HostAdapterDependencies = {
    ...rawDependencies,
    ...(rawDependencies.commandRunner
      ? {}
      : { commandRunner: scopedCommandRunner(defaultCommandRunner, env) }),
  };
  const launcherConfig = loadReceiverLauncherConfig(config, env, dependencies);
  const launcher =
    dependencies.launcher ??
    createReceiverLauncherAdapter(launcherConfig, dependencies.receiverLauncherDependencies ?? {});
  const wrappedLauncher: BrokerLauncherAdapter = {
    launch(launchInput: BrokerLauncherLaunchInput) {
      return launcher.launch(launchInput);
    },
    destroy(handle, runKey) {
      return launcher.destroy(handle, runKey);
    },
  };
  const supervisor: BrokerSupervisorAdapter = {
    preflight: createPreflight(dependencies),
    dispatch: createDispatch(config, env, dependencies),
    collectStagingEvidence: createCollectStagingEvidence(config, env),
    cleanup: createCleanup(config, env, dependencies, launcher, launcherConfig),
  };
  return { launcher: wrappedLauncher, supervisor };
}
