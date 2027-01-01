import {
  chmodSync,
  chownSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  expectationFromProvisioning,
  readRunnerProvisioningRecord,
  verifyRunnerAssignmentEvidenceFile,
  writeRunnerAssignmentEvidence,
} from "./assignment.ts";
import type {
  RunnerAssignmentResult,
  SignedRunnerProvisioningRecord,
  VerifiedRunnerAssignment,
} from "./assignment.ts";
import { validateStagingEvidence } from "./broker-evidence.ts";
import type { StagingEvidenceExpectation } from "./broker-evidence.ts";
import { loadBrokerConfig, resolveBrokerSigningKey } from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import { BrokerError } from "./broker-request.ts";
import { BrokerStateStore, brokerOwner } from "./broker-state.ts";
import type { BrokerRunState } from "./broker-state.ts";
import {
  STAGING_OLLAMA_BASE_URL,
  STAGING_OLLAMA_TAGS_URL,
  createDockerRuntimeBackend,
  createPreparedRun,
  defaultCommandRunner,
  provisionPreparedRun,
  resolveStagingHostIpv4,
  validateStagingHostIpv4,
} from "./runtime.ts";
import type {
  ProvisionPreparedRunOptions,
  RuntimeBackend,
  StartRunOptions,
  StartedRun,
} from "./runtime.ts";
import {
  runTrustedStagingSuite,
  sanitizeDiagnosticText,
  waitForRunnerAssignment,
} from "./supervisor.ts";
import type {
  SupervisedJobOutcome,
  TrustedStagingSuiteOptions,
  WaitForRunnerAssignmentOptions,
} from "./supervisor.ts";
import {
  atomicWriteFile,
  atomicWriteJson,
  ensureDir,
  isRecord,
  pathInside,
  randomToken,
  readJsonFile,
  safeJoin,
  stableDigest,
  withFileLock,
} from "./util.ts";
import {
  classifyWorkerProcessRecord,
  currentProcessIdentity,
  processCommandMatchesWorker,
  readWorkerProcessRecordFile,
} from "./worker-process.ts";
import type { WorkerProcessRecord } from "./worker-process.ts";

export const HOST_WORKER_RESULT_SCHEMA_VERSION = 1;
export const HOST_WORKER_SUITE_TIMEOUT_MS = 160 * 60 * 1000;
export const HOST_MIN_GPU_FREE_MEMORY_MIB = 10 * 1024;
export const HOST_GPU_WAIT_TIMEOUT_MS = 6 * 60 * 1000;
export const RUNTIME_GID_ENV = "GEMASTIK_RUNTIME_GID";
export const RUNTIME_UID_ENV = "GEMASTIK_RUNTIME_UID";
export const HOST_WORKER_RESULT_FILE = "worker-result.json";
export const HOST_WORKER_STAGING_SUITE_RESULT_FILE = "staging-suite-result.json";
export const HOST_WORKER_LOG_FILE = "worker.log";
export const HOST_WORKER_LOCK_FILE = "worker.lock";
export const HOST_WORKER_PID_FILE = "worker.pid";
export const GUEST_RESULT_SCHEMA_VERSION = 1;

function persistStagingDiagnostics(options: {
  sourceRunRoot: string;
  stateRunDir: string;
  secrets: string[];
}): void {
  try {
    const source = path.join(options.sourceRunRoot, "logs");
    const destination = path.join(options.stateRunDir, "diagnostics");
    ensureDir(destination, 0o700);
    for (const name of ["staging-suite-error.log", "compose-failure.log", "vram.log"]) {
      const file = path.join(source, name);
      if (!existsSync(file)) continue;
      const sanitized = sanitizeDiagnosticText(readFileSync(file, "utf8"), {
        secrets: options.secrets,
        maxLength: 128 * 1024,
      });
      atomicWriteFile(safeJoin(destination, name), sanitized, { mode: 0o600 });
    }
    const e2eFiles = [
      ["report.json", "e2e-report.json"],
      ["playwright.json", "e2e-playwright.json"],
      ["state.json", "e2e-state.json"],
    ] as const;
    for (const [sourceName, destName] of e2eFiles) {
      const file = path.join(options.sourceRunRoot, "evidence", "e2e", sourceName);
      if (!existsSync(file)) continue;
      const sanitized = sanitizeDiagnosticText(readFileSync(file, "utf8"), {
        secrets: options.secrets,
        maxLength: 256 * 1024,
      });
      atomicWriteFile(safeJoin(destination, destName), sanitized, { mode: 0o600 });
    }
  } catch {
    void 0;
  }
}

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
function defaultVerifierAppFile(env: NodeJS.ProcessEnv): string {
  const home = env["HOME"] ?? homedir();
  return path.join(home, ".gemastik", "secrets", "nightly", "verifier-app.json");
}

export interface HostWorkerPaths {
  runDir: string;
  workerLogFile: string;
  workerLockFile: string;
  workerPidFile: string;
  workerResultFile: string;
  stagingSuiteResultFile: string;
  guestResultFile: string;
  candidateStageDir: string;
}

export function assertHostWorkerRunKey(runKey: string): string {
  if (typeof runKey !== "string" || !RUN_KEY_PATTERN.test(runKey)) {
    throw new BrokerError("runKey host worker tidak valid");
  }
  return runKey;
}

export function hostWorkerPaths(stateRoot: string, runKey: string): HostWorkerPaths {
  const key = assertHostWorkerRunKey(runKey);
  const runDir = safeJoin(stateRoot, "runs", key);
  return {
    runDir,
    workerLogFile: path.join(runDir, HOST_WORKER_LOG_FILE),
    workerLockFile: path.join(runDir, HOST_WORKER_LOCK_FILE),
    workerPidFile: path.join(runDir, HOST_WORKER_PID_FILE),
    workerResultFile: path.join(runDir, HOST_WORKER_RESULT_FILE),
    stagingSuiteResultFile: path.join(runDir, HOST_WORKER_STAGING_SUITE_RESULT_FILE),
    guestResultFile: safeJoin(stateRoot, "results", `${key}.json`),
    candidateStageDir: path.join(runDir, "candidate"),
  };
}

export interface HostWorkerResult {
  schemaVersion: 1;
  runKey: string;
  jobId: number;
  candidateSha: string;
  status: "success" | "failure";
  result: "success" | "failure";
  assignmentDigest: string | null;
  evidenceDigest: string | null;
  checks: Array<{ name: string; result: string }>;
  error?: string | undefined;
  startedAt: string;
  finishedAt: string;
}

export interface GuestResultRecord {
  type: "result";
  schemaVersion: 1;
  runKey: string;
  jobId: number;
  candidateSha: string;
  result: "success" | "failure";
  evidenceDigest: string;
}

function isHostWorkerResult(value: unknown): value is HostWorkerResult {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== 1) return false;
  if (typeof value["runKey"] !== "string") return false;
  if (value["result"] !== "success" && value["result"] !== "failure") return false;
  if (value["status"] !== "success" && value["status"] !== "failure") return false;
  if (typeof value["jobId"] !== "number" || !Number.isInteger(value["jobId"])) return false;
  if (typeof value["candidateSha"] !== "string") return false;
  if (value["assignmentDigest"] !== null && typeof value["assignmentDigest"] !== "string") {
    return false;
  }
  if (value["evidenceDigest"] !== null && typeof value["evidenceDigest"] !== "string") {
    return false;
  }
  const checks: unknown = value["checks"];
  if (!Array.isArray(checks)) return false;
  if (
    checks.some(
      (entry: unknown) =>
        !isRecord(entry) ||
        typeof entry["name"] !== "string" ||
        typeof entry["result"] !== "string",
    )
  ) {
    return false;
  }
  if (typeof value["startedAt"] !== "string" || typeof value["finishedAt"] !== "string") {
    return false;
  }
  if (value["error"] !== undefined && typeof value["error"] !== "string") return false;
  return true;
}

export function readHostWorkerResultFile(
  stateRoot: string,
  runKey: string,
): HostWorkerResult | null {
  const paths = hostWorkerPaths(stateRoot, runKey);
  let raw: unknown;
  try {
    raw = readJsonFile(paths.workerResultFile);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error["code"] : undefined;
    if (code === "ENOENT") return null;
    throw new BrokerError(
      `Hasil worker host rusak: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isHostWorkerResult(raw) || raw.runKey !== runKey) {
    throw new BrokerError("Hasil worker host tidak valid");
  }
  return raw;
}

export function readStagingSuiteResultFile(stateRoot: string, runKey: string): unknown {
  const paths = hostWorkerPaths(stateRoot, runKey);
  let raw: unknown;
  try {
    raw = readJsonFile(paths.stagingSuiteResultFile);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error["code"] : undefined;
    if (code === "ENOENT") {
      throw new BrokerError("Bukti mentah staging suite tidak ditemukan");
    }
    throw new BrokerError(
      `Bukti mentah staging suite tidak dapat dibaca: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(raw)) throw new BrokerError("Bukti mentah staging suite tidak valid");
  if (Object.hasOwn(raw, "hmac")) {
    throw new BrokerError("Bukti mentah staging suite tidak boleh sudah bertanda tangan");
  }
  return raw;
}

export interface MaterializeCandidateInput {
  config: BrokerConfig;
  state: BrokerRunState;
  provisioning: SignedRunnerProvisioningRecord;
  token: string;
  targetDir: string;
  env: NodeJS.ProcessEnv;
}

export interface HostWorkerDependencies {
  now?: (() => Date) | undefined;
  sleep?: ((milliseconds: number) => Promise<void>) | undefined;
  logger?: ((line: string) => void) | undefined;
  fetchImpl?: typeof fetch | undefined;
  apiUrl?: string | undefined;
  loadConfig?: ((file: string) => BrokerConfig) | undefined;
  resolveSigningKey?: ((config: BrokerConfig, env: NodeJS.ProcessEnv) => string) | undefined;
  getGitHubToken?:
    | ((input: {
        config: BrokerConfig;
        env: NodeJS.ProcessEnv;
        fetchImpl?: typeof fetch | undefined;
        now?: (() => Date) | undefined;
      }) => Promise<string>)
    | undefined;
  waitForAssignment?:
    ((options: WaitForRunnerAssignmentOptions) => Promise<RunnerAssignmentResult>) | undefined;
  materializeCandidate?: ((input: MaterializeCandidateInput) => Promise<void> | void) | undefined;
  allocatePorts?: (() => Promise<Record<string, number>>) | undefined;
  resolveHostIp?: (() => Promise<string>) | undefined;
  createPreparedRun?: ((options: StartRunOptions) => StartedRun) | undefined;
  provisionPreparedRun?:
    ((started: StartedRun, options: ProvisionPreparedRunOptions) => StartedRun) | undefined;
  runTrustedStagingSuite?:
    ((options: TrustedStagingSuiteOptions) => SupervisedJobOutcome) | undefined;
  prepareRuntimeEnvironment?: ((prepared: StartedRun) => void) | undefined;
  runtimeBackend?: RuntimeBackend | undefined;
  commandRunner?: typeof defaultCommandRunner | undefined;
  gpuProbe?: (() => string) | undefined;
  minGpuFreeMemoryMiB?: number | undefined;
  gpuWaitTimeoutMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  requestTimeoutMs?: number | undefined;
  stateWaitTimeoutMs?: number | undefined;
  isProcessAlive?: ((pid: number) => boolean) | undefined;
}

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error["code"];
    return typeof code === "string" ? code : null;
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function workerRecordIsAlive(
  record: WorkerProcessRecord,
  dependencies: HostWorkerDependencies,
  context: { runKey: string; stateRoot: string },
): boolean {
  if (record.schemaVersion === 2 && (record.bootId !== null || record.startTimeTicks !== null)) {
    const status = classifyWorkerProcessRecord(record);
    if (status === "alive") return true;
    if (status === "dead" || status === "reused") return false;
    if (dependencies.isProcessAlive) return dependencies.isProcessAlive(record.pid);
    return true;
  }
  if (dependencies.isProcessAlive) return dependencies.isProcessAlive(record.pid);
  const cmdStatus = processCommandMatchesWorker(record.pid, context);
  if (cmdStatus === "alive") return true;
  if (cmdStatus === "dead" || cmdStatus === "reused") return false;
  return defaultIsProcessAlive(record.pid);
}

function writeWorkerLockRecord(
  file: string,
  runKey: string,
  stateRoot: string,
  startedAt: string,
  exclusive: boolean,
): void {
  const identity = currentProcessIdentity();
  const content =
    JSON.stringify({
      schemaVersion: 2,
      pid: process.pid,
      runKey,
      stateRoot,
      startedAt,
      bootId: identity?.bootId ?? null,
      startTimeTicks: identity?.startTimeTicks ?? null,
    }) + "\n";
  if (!exclusive) {
    atomicWriteJson(
      file,
      {
        schemaVersion: 2,
        pid: process.pid,
        runKey,
        stateRoot,
        startedAt,
        bootId: identity?.bootId ?? null,
        startTimeTicks: identity?.startTimeTicks ?? null,
      },
      0o600,
    );
    return;
  }
  const fd = openSync(file, "wx", 0o600);
  try {
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
}

function acquireWorkerLock(
  paths: HostWorkerPaths,
  dependencies: HostWorkerDependencies,
  runKey: string,
  stateRoot: string,
  startedAt: string,
): boolean {
  ensureDir(paths.runDir, 0o700);
  return withFileLock(
    `${paths.workerLockFile}.guard`,
    () => {
      if (existsSync(paths.workerLockFile)) {
        const record = readWorkerProcessRecordFile(paths.workerLockFile);
        if (record === null) {
          throw new BrokerError("Kunci worker host rusak");
        }
        if (record.schemaVersion === 2 && record.runKey !== undefined && record.runKey !== runKey) {
          return false;
        }
        if (
          record.schemaVersion === 2 &&
          record.stateRoot !== undefined &&
          path.resolve(record.stateRoot) !== path.resolve(stateRoot)
        ) {
          return false;
        }
        if (workerRecordIsAlive(record, dependencies, { runKey, stateRoot })) return false;
        rmSync(paths.workerLockFile, { force: true });
      }
      writeWorkerLockRecord(paths.workerLockFile, runKey, stateRoot, startedAt, true);
      return true;
    },
    { timeoutMs: 5_000, staleMs: 30_000 },
  );
}

function releaseWorkerFiles(paths: HostWorkerPaths): void {
  const identity = currentProcessIdentity();
  withFileLock(
    `${paths.workerLockFile}.guard`,
    () => {
      for (const file of [paths.workerLockFile, paths.workerPidFile]) {
        if (!existsSync(file)) continue;
        const record = readWorkerProcessRecordFile(file);
        const owned =
          record !== null &&
          record.pid === process.pid &&
          (record.bootId === undefined ||
            record.bootId === null ||
            identity === null ||
            (record.bootId === identity.bootId &&
              record.startTimeTicks === identity.startTimeTicks));
        if (owned) {
          try {
            rmSync(file, { force: true });
          } catch {
            void 0;
          }
        }
      }
    },
    { timeoutMs: 5_000, staleMs: 30_000 },
  );
}

export function readRootOnlyCredentialFile(file: string, label: string): string {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number | undefined;
  try {
    try {
      fd = openSync(file, constants.O_RDONLY | noFollow);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code === "ENOENT") throw new BrokerError(`${label} tidak ditemukan`);
      if (code === "ELOOP") throw new BrokerError(`${label} tidak boleh berupa symlink`);
      throw new BrokerError(`${label} tidak dapat dibaca`);
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new BrokerError(`${label} harus berupa berkas reguler`);
    if (process.platform === "win32") {
      const linkStat = lstatSync(file);
      if (linkStat.isSymbolicLink()) {
        throw new BrokerError(`${label} tidak boleh berupa symlink`);
      }
      if (!linkStat.isFile()) throw new BrokerError(`${label} harus berupa berkas reguler`);
    }
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
      throw new BrokerError(`${label} wajib memiliki izin root-only (0600)`);
    }
    try {
      return readFileSync(fd, "utf8");
    } catch {
      throw new BrokerError(`${label} tidak dapat dibaca`);
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

interface VerifierTokenMintInput {
  appId: number;
  installationId: number;
  privateKey: string;
  apiUrl: string;
  repository: string;
  nowSeconds?: number | undefined;
}

interface VerifierTokenMintResult {
  token: string;
  expiresAt: string | null;
}

const APP_TOKEN_SCRIPT = realpathSync(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/scripts/github-app-token.ts", import.meta.url),
  ),
);

function spawnGithubAppTokenMint(input: VerifierTokenMintInput): VerifierTokenMintResult {
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
    LANG: "C.UTF-8",
  };
  if (typeof process.env["SystemRoot"] === "string")
    childEnv["SystemRoot"] = process.env["SystemRoot"];
  if (typeof process.env["SYSTEMROOT"] === "string")
    childEnv["SYSTEMROOT"] = process.env["SYSTEMROOT"];
  const result = spawnSync(process.execPath, [APP_TOKEN_SCRIPT, "--mint-stdin"], {
    input: JSON.stringify({
      ...input,
      permissions: { actions: "read", contents: "read", metadata: "read" },
    }),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 256 * 1024,
    env: childEnv,
  });
  if (result.error) {
    throw new BrokerError("Proses pembuatan token verifier gagal dijalankan");
  }
  if (result.status !== 0) {
    throw new BrokerError("Pembuatan token verifier gagal");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new BrokerError("Respons pembuatan token verifier tidak valid");
  }
  if (!isRecord(parsed)) throw new BrokerError("Respons pembuatan token verifier tidak valid");
  const { token, expiresAt } = parsed;
  if (typeof token !== "string" || token.length === 0 || /\s/.test(token)) {
    throw new BrokerError("Token verifier GitHub tidak valid");
  }
  return { token, expiresAt: typeof expiresAt === "string" ? expiresAt : null };
}

export async function resolveVerifierToken(options: {
  config: BrokerConfig;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  mintToken?: ((input: VerifierTokenMintInput) => Promise<VerifierTokenMintResult>) | undefined;
}): Promise<string> {
  const tokenFile = options.env["PUBLIC_VERIFIER_TOKEN_FILE"];
  if (typeof tokenFile === "string" && tokenFile.trim().length > 0) {
    if (!path.isAbsolute(tokenFile)) {
      throw new BrokerError("PUBLIC_VERIFIER_TOKEN_FILE wajib berupa path absolut");
    }
    const token = readRootOnlyCredentialFile(tokenFile, "Berkas token verifier").trim();
    if (!token || /\s/.test(token)) {
      throw new BrokerError("Token verifier GitHub tidak valid");
    }
    return token;
  }
  const appFile =
    typeof options.env["GEMASTIK_VERIFIER_APP_FILE"] === "string" &&
    options.env["GEMASTIK_VERIFIER_APP_FILE"].trim().length > 0
      ? options.env["GEMASTIK_VERIFIER_APP_FILE"].trim()
      : defaultVerifierAppFile(options.env);
  if (!path.isAbsolute(appFile)) {
    throw new BrokerError("Path kredensial App verifier wajib absolut");
  }
  const appText = readRootOnlyCredentialFile(appFile, "Kredensial App verifier");
  let parsed: unknown;
  try {
    parsed = JSON.parse(appText) as unknown;
  } catch {
    throw new BrokerError("Kredensial App verifier bukan JSON valid");
  }
  if (!isRecord(parsed)) throw new BrokerError("Kredensial App verifier tidak valid");
  const appId = parsed["appId"];
  const installationId = parsed["installationId"];
  const privateKeyPath = parsed["privateKeyPath"];
  if (
    typeof appId !== "number" ||
    !Number.isInteger(appId) ||
    appId <= 0 ||
    typeof installationId !== "number" ||
    !Number.isInteger(installationId) ||
    installationId <= 0 ||
    typeof privateKeyPath !== "string" ||
    !path.isAbsolute(privateKeyPath)
  ) {
    throw new BrokerError("Kredensial App verifier tidak lengkap atau tidak valid");
  }
  const privateKey = readRootOnlyCredentialFile(privateKeyPath, "Kunci privat App verifier").trim();
  if (!privateKey) throw new BrokerError("Kunci privat App verifier kosong");
  const apiUrl =
    typeof options.env["GEMASTIK_GITHUB_API_URL"] === "string" &&
    options.env["GEMASTIK_GITHUB_API_URL"].trim().length > 0
      ? options.env["GEMASTIK_GITHUB_API_URL"].trim()
      : "https://api.github.com";
  const mintToken =
    options.mintToken ??
    ((input: VerifierTokenMintInput) => Promise.resolve(spawnGithubAppTokenMint(input)));
  const minted = await mintToken({
    apiUrl,
    appId,
    installationId,
    privateKey,
    repository: options.config.target.repository,
    ...(options.now ? { nowSeconds: Math.floor(options.now().getTime() / 1000) } : {}),
  });
  if (!minted.token || /\s/.test(minted.token)) {
    throw new BrokerError("Token instalasi verifier tidak valid");
  }
  return minted.token;
}

function validateProvisioningForState(
  config: BrokerConfig,
  state: BrokerRunState,
  record: SignedRunnerProvisioningRecord,
): void {
  if (!state.receiverVm || !state.gpuRuntime) {
    throw new BrokerError("State broker belum mengikat VM penerima dan runtime GPU");
  }
  if (
    record.repositoryId !== state.repositoryId ||
    record.repositoryFullName !== state.repository ||
    record.workflowPath !== config.workflowPath ||
    record.mainSha !== state.expectedMainSha ||
    record.candidateSha !== state.candidateSha ||
    record.runId !== state.runId ||
    record.runAttempt !== state.runAttempt ||
    record.runKey !== state.runKey ||
    record.jobName !== config.stagingJobName ||
    record.runnerId !== state.runnerId ||
    record.runnerName !== `gemastik-${state.runnerLabel}` ||
    record.runnerLabel !== state.runnerLabel ||
    record.receiverVmName !== state.receiverVm.vmName ||
    record.receiverVmId !== state.receiverVm.vmId ||
    (record.correlationId !== undefined && record.correlationId !== state.correlationId)
  ) {
    throw new BrokerError("Rekaman provisioning tidak cocok dengan state broker");
  }
}

function stagingExpectation(
  state: BrokerRunState,
  assignmentDigest: string,
): StagingEvidenceExpectation {
  if (!state.receiverVm || !state.gpuRuntime) {
    throw new BrokerError("State broker belum mengikat VM penerima dan runtime GPU");
  }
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
    receiverVmName: state.receiverVm.vmName,
    gpuRuntimeName: state.gpuRuntime.runtimeName,
    expectedStagingJobId: state.stagingJobId,
    runnerId: state.runnerId,
    runnerLabel: state.runnerLabel,
  };
}

function writeAssignmentFailureEvidence(options: {
  config: BrokerConfig;
  state: BrokerRunState;
  signingKey: string;
  now: () => Date;
  assignment?: VerifiedRunnerAssignment | undefined;
  reason: string;
}): void {
  if (!options.state.receiverVm) return;
  try {
    writeRunnerAssignmentEvidence({
      stateRoot: options.config.stateRoot,
      signingKey: options.signingKey,
      payload: {
        schemaVersion: 1,
        runId: options.state.runId,
        runAttempt: options.state.runAttempt,
        runKey: options.state.runKey,
        mainSha: options.state.expectedMainSha,
        candidateSha: options.state.candidateSha,
        repositoryId: options.state.repositoryId,
        repositoryFullName: options.state.repository,
        workflowPath: options.config.workflowPath,
        event: options.assignment?.event ?? "schedule",
        ref: options.assignment?.ref ?? "refs/heads/main",
        jobName: options.config.stagingJobName,
        jobId: options.assignment?.jobId ?? 0,
        runnerId: options.state.runnerId,
        runnerName: `gemastik-${options.state.runnerLabel}`,
        runnerLabel: options.state.runnerLabel,
        receiverVmName: options.state.receiverVm.vmName,
        receiverVmId: options.state.receiverVm.vmId,
        gpuRuntimeName: options.state.gpuRuntime?.runtimeName ?? "belum-ada",
        assignmentDigest: options.assignment?.assignmentDigest ?? "0".repeat(64),
        ok: false,
        verifiedAt: options.now().toISOString(),
        error: options.reason,
      },
    });
  } catch {
    void 0;
  }
}

function gitEnvironment(token: string, sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString(
    "base64",
  )}`;
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: header,
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const key of ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot"]) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  return env;
}

function runGit(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync("git", [...args], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new BrokerError(`Git gagal dijalankan: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr}\n${result.stdout}`.trim().slice(-2000);
    throw new BrokerError(`Git gagal (kode ${String(result.status)}): ${detail}`);
  }
  return typeof result.stdout === "string" ? result.stdout : "";
}

function defaultMaterializeCandidate(input: MaterializeCandidateInput): void {
  const stage = input.targetDir;
  ensureDir(stage, 0o700);
  const authEnv = gitEnvironment(input.token, input.env);
  const remote = `https://github.com/${input.state.repository}.git`;
  runGit(["init", "-q", stage], stage, authEnv);
  runGit(
    ["fetch", "--no-tags", remote, input.state.candidateSha, input.state.expectedMainSha],
    stage,
    authEnv,
  );
  runGit(["checkout", "-q", "--detach", input.state.candidateSha], stage, authEnv);
  const head = runGit(["rev-parse", "HEAD"], stage, authEnv).trim();
  if (head !== input.state.candidateSha) {
    throw new BrokerError("Checkout kandidat tidak berada pada candidateSha");
  }
  const ancestor = spawnSync(
    "git",
    [
      "-C",
      stage,
      "merge-base",
      "--is-ancestor",
      input.state.expectedMainSha,
      input.state.candidateSha,
    ],
    { env: authEnv, encoding: "utf8", timeout: 60_000 },
  );
  if (ancestor.status !== 0) {
    throw new BrokerError("expectedMainSha bukan leluhur candidateSha");
  }
}

function randomBase64Key(): string {
  return randomBytes(32).toString("base64");
}

function quoteEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function grantGroupReadAccess(root: string, gid: number): void {
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) continue;
    if (!stat.isDirectory() && !stat.isFile()) continue;
    chownSync(current, -1, gid);
    const mode = stat.mode & 0o777;
    if (stat.isDirectory()) {
      chmodSync(current, mode | 0o050);
      for (const entry of readdirSync(current)) {
        stack.push(path.join(current, entry));
      }
    } else {
      chmodSync(current, mode | 0o040);
    }
  }
}

export function prepareRootlessRuntimeAccess(options: {
  stateRunDir: string;
  candidateDir: string;
  runRoot: string;
  runtimeUid: number;
  runtimeGid: number;
  runKey: string;
}): void {
  if (!Number.isSafeInteger(options.runtimeUid) || options.runtimeUid <= 0) {
    throw new BrokerError("UID runtime rootless tidak valid");
  }
  if (!Number.isSafeInteger(options.runtimeGid) || options.runtimeGid <= 0) {
    throw new BrokerError("GID runtime rootless tidak valid");
  }
  if (process.platform !== "linux") {
    throw new BrokerError("Penyiapan akses runtime rootless hanya didukung Linux");
  }
  const uid = options.runtimeUid;
  const gid = options.runtimeGid;
  chownSync(options.stateRunDir, -1, gid);
  chmodSync(options.stateRunDir, (lstatSync(options.stateRunDir).mode & 0o777) | 0o010);
  grantGroupReadAccess(options.candidateDir, gid);
  chownSync(options.runRoot, -1, gid);
  chmodSync(options.runRoot, (lstatSync(options.runRoot).mode & 0o777) | 0o050);
  for (const shared of ["cache", "tmp", "deps"]) {
    const directory = path.join(options.runRoot, shared);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chownSync(directory, -1, gid);
    chmodSync(directory, (lstatSync(directory).mode & 0o777) | 0o050);
  }
  const cacheOverlay = path.join(options.runRoot, "cache-overlay");
  const buildCacheDir = path.join(cacheOverlay, "build");
  for (const directory of [cacheOverlay, buildCacheDir]) {
    mkdirSync(directory, { recursive: true, mode: 0o770 });
    chownSync(directory, -1, gid);
    chmodSync(directory, 0o770);
  }
  const aiPlaneHome = path.join(options.runRoot, "ai-plane-home");
  const prefix = options.runKey.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const bindRoots = [
    path.join(aiPlaneHome, "data", "mineru-api"),
    path.join(aiPlaneHome, "data", "firecrawl-postgres"),
    path.join(aiPlaneHome, "data", "index-slots", prefix, "postgres"),
    path.join(aiPlaneHome, "data", "index-slots", prefix, "lightrag"),
  ];
  grantGroupReadAccess(aiPlaneHome, gid);
  for (const bindRoot of bindRoots) {
    mkdirSync(bindRoot, { recursive: true, mode: 0o777 });
    let current = bindRoot;
    while (current.startsWith(`${aiPlaneHome}${path.sep}`)) {
      const stat = lstatSync(current);
      if (stat.isDirectory()) {
        chownSync(current, uid, gid);
        if (current === bindRoot) {
          chmodSync(current, 0o777);
        } else {
          chmodSync(current, 0o750);
        }
      }
      current = path.dirname(current);
    }
  }
}

function linkSharedCacheDirectory(options: {
  linkPath: string;
  targetPath: string;
  targetLabel: string;
  linkLabel: string;
  replaceEmptyDirectory: boolean;
}): void {
  if (!path.isAbsolute(options.targetPath)) {
    throw new BrokerError(`${options.targetLabel} wajib berupa path absolut`);
  }
  if (!path.isAbsolute(options.linkPath)) {
    throw new BrokerError(`${options.linkLabel} wajib berupa path absolut`);
  }
  const linkPath = path.resolve(options.linkPath);
  const targetPath = path.resolve(options.targetPath);
  if (pathInside(linkPath, targetPath) || pathInside(targetPath, linkPath)) {
    throw new BrokerError(
      `${options.linkLabel} dan ${options.targetLabel} tidak boleh saling memuat`,
    );
  }
  mkdirSync(path.dirname(linkPath), { recursive: true, mode: 0o700 });
  let existing: ReturnType<typeof lstatSync> | null = null;
  try {
    existing = lstatSync(linkPath);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      if (readlinkSync(linkPath) !== targetPath) {
        throw new BrokerError(`${options.linkLabel} tidak menunjuk cache yang benar`);
      }
      return;
    }
    if (options.replaceEmptyDirectory && existing.isDirectory()) {
      try {
        rmdirSync(linkPath);
        existing = null;
      } catch {
        throw new BrokerError(`${options.linkLabel} harus berupa symlink`);
      }
    } else {
      throw new BrokerError(`${options.linkLabel} harus berupa symlink`);
    }
  }
  let cacheStat: ReturnType<typeof lstatSync>;
  try {
    cacheStat = lstatSync(targetPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new BrokerError(`${options.targetLabel} tidak ditemukan: ${targetPath}`);
    }
    throw error;
  }
  if (!cacheStat.isDirectory() || cacheStat.isSymbolicLink()) {
    throw new BrokerError(`${options.targetLabel} wajib berupa direktori reguler`);
  }
  symlinkSync(targetPath, linkPath, process.platform === "win32" ? "junction" : "dir");
}

export function linkStagingModelCache(options: {
  aiPlaneHome: string;
  modelCacheRoot: string;
}): void {
  if (!path.isAbsolute(options.aiPlaneHome)) {
    throw new BrokerError("AI_PLANE_HOME wajib berupa path absolut");
  }
  if (!path.isAbsolute(options.modelCacheRoot)) {
    throw new BrokerError("MODEL_CACHE_ROOT wajib berupa path absolut");
  }
  const aiPlaneHome = path.resolve(options.aiPlaneHome);
  const modelCacheRoot = path.resolve(options.modelCacheRoot);
  if (pathInside(aiPlaneHome, modelCacheRoot) || pathInside(modelCacheRoot, aiPlaneHome)) {
    throw new BrokerError("Cache model dan AI_PLANE_HOME tidak boleh saling memuat");
  }
  linkSharedCacheDirectory({
    linkPath: path.join(aiPlaneHome, "data", "models"),
    targetPath: modelCacheRoot,
    targetLabel: "Cache model",
    linkLabel: "Path data/models staging",
    replaceEmptyDirectory: false,
  });
}

const STAGING_PORT_NAMES = [
  "ai-plane-adapter",
  "firecrawl",
  "platform-api",
  "platform-web",
  "platform-db",
  "platform-seaweedfs",
  "ppid-api",
  "ppid-mcp",
  "ppid-web",
  "dukcapil-api",
  "dukcapil-mcp",
  "dpmptsp-api",
  "dpmptsp-mcp",
] as const;

export async function allocateStagingLoopbackPorts(): Promise<Record<string, number>> {
  const servers: Array<{ name: string; server: Server }> = [];
  const ports: Record<string, number> = {};
  try {
    for (const name of STAGING_PORT_NAMES) {
      const port = await new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.unref();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (!address || typeof address === "string") {
            server.close();
            reject(new BrokerError("Port loopback staging tidak tersedia"));
            return;
          }
          servers.push({ name, server });
          resolve(address.port);
        });
      });
      if (Object.values(ports).includes(port)) {
        throw new BrokerError("Alokasi port loopback staging menghasilkan port duplikat");
      }
      ports[name] = port;
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map(
        ({ server }) =>
          new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
          }),
      ),
    );
  }
}

export function linkStagingPlaywrightCache(options: {
  playwrightCacheDir: string;
  sharedCacheDir: string;
}): void {
  linkSharedCacheDirectory({
    linkPath: options.playwrightCacheDir,
    targetPath: options.sharedCacheDir,
    targetLabel: "Cache Playwright",
    linkLabel: "Path cache Playwright staging",
    replaceEmptyDirectory: true,
  });
}

function runtimeGidFromEnv(env: NodeJS.ProcessEnv): number | null {
  const raw = env[RUNTIME_GID_ENV];
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  if (!/^[1-9][0-9]*$/.test(raw.trim())) {
    throw new BrokerError(`${RUNTIME_GID_ENV} wajib bilangan bulat positif`);
  }
  return Number(raw.trim());
}

function runtimeUidFromEnv(env: NodeJS.ProcessEnv): number | null {
  const raw = env[RUNTIME_UID_ENV];
  if (typeof raw === "string" && raw.trim().length > 0) {
    if (!/^[1-9][0-9]*$/.test(raw.trim())) {
      throw new BrokerError(`${RUNTIME_UID_ENV} wajib bilangan bulat positif`);
    }
    return Number(raw.trim());
  }
  const dockerHost = env["DOCKER_HOST"];
  if (typeof dockerHost === "string" && dockerHost.startsWith("unix:///")) {
    const match = /^unix:\/\/\/run\/user\/([1-9][0-9]*)\/docker\.sock$/.exec(dockerHost);
    if (match?.[1]) return Number(match[1]);
    try {
      const socketPath = dockerHost.slice("unix://".length);
      const uid = statSync(socketPath).uid;
      if (Number.isSafeInteger(uid) && uid > 0) return uid;
    } catch {
      void 0;
    }
  }
  return null;
}

export async function resolveStagingOllamaHostIp(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const configured = env["STAGING_OLLAMA_HOST_IP"]?.trim();
  if (configured && configured.length > 0) return validateStagingHostIpv4(configured);
  try {
    const ip = await new Promise<string>((resolveIp, rejectIp) => {
      const socket = createSocket("udp4");
      const reject = (): void => {
        socket.close();
        rejectIp(new BrokerError("Alamat IP host Ollama staging tidak dapat ditentukan"));
      };
      socket.once("error", reject);
      socket.connect(53, "1.1.1.1", () => {
        const address = socket.address().address;
        socket.close();
        resolveIp(address);
      });
    });
    return validateStagingHostIpv4(ip);
  } catch {
    return resolveStagingHostIpv4(env);
  }
}

export function augmentStagingRuntimeEnvironment(prepared: StartedRun): void {
  const e: Record<string, string> = { ...prepared.environment.env };
  const get = (key: string, fallback = ""): string => {
    const value = e[key];
    return typeof value === "string" && value.length > 0 ? value : fallback;
  };
  const setDefault = (key: string, value: string): void => {
    if (get(key).length === 0) e[key] = value;
  };
  const modelCacheRoot = e["MODEL_CACHE_ROOT"];
  if (typeof modelCacheRoot === "string" && path.isAbsolute(modelCacheRoot)) {
    linkStagingModelCache({
      aiPlaneHome: prepared.paths.aiPlaneHome,
      modelCacheRoot,
    });
    const playwrightCacheDir = e["PLAYWRIGHT_BROWSERS_PATH"];
    if (typeof playwrightCacheDir === "string" && path.isAbsolute(playwrightCacheDir)) {
      linkStagingPlaywrightCache({
        playwrightCacheDir,
        sharedCacheDir: path.join(path.dirname(modelCacheRoot), "playwright"),
      });
    }
  }
  const prefix = prepared.identity.runKey.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const platformWebUrl = `http://127.0.0.1:${get("PLATFORM_WEB_PORT", "13000")}`;
  const platformApiUrl = `http://127.0.0.1:${get("PLATFORM_API_PORT", "14000")}`;
  const ppidWebUrl = `http://127.0.0.1:${get("PPID_WEB_PORT", "15001")}`;
  const ppidApiUrl = `http://127.0.0.1:${get("PPID_API_PORT", "14001")}`;
  const ppidMcpUrl = `http://127.0.0.1:${get("PPID_MCP_PORT", "14101")}`;
  const dukcapilApiUrl = `http://127.0.0.1:${get("DUKCAPIL_API_PORT", "14002")}`;
  const dukcapilMcpUrl = `http://127.0.0.1:${get("DUKCAPIL_MCP_PORT", "14102")}`;
  const dpmptspApiUrl = `http://127.0.0.1:${get("DPMPTSP_API_PORT", "14003")}`;
  const dpmptspMcpUrl = `http://127.0.0.1:${get("DPMPTSP_MCP_PORT", "14103")}`;
  const seaweedPublicUrl = `http://127.0.0.1:${get("PLATFORM_SEAWEEDFS_PORT", "18333")}`;

  setDefault("OLLAMA_BASE_URL", STAGING_OLLAMA_BASE_URL);
  setDefault("AI_PLANE_OLLAMA_URL", STAGING_OLLAMA_BASE_URL);
  setDefault("STAGING_OLLAMA_MODE", "host");
  setDefault("APP_URL", platformWebUrl);
  setDefault("STORAGE_PUBLIC_ENDPOINT", seaweedPublicUrl);
  setDefault("GOV_AGENT_ATTACHMENT_KEY", randomBase64Key());
  setDefault("GOV_AGENT_COOKIE_HASH_KEY", randomBase64Key());
  setDefault("MCP_CREDENTIAL_KEY_BASE64", randomBase64Key());
  setDefault("LIGHTRAG_WORKSPACE_SECRET", randomBase64Key());
  setDefault("POSTGRES_DATABASE", get("POSTGRES_DB", `platform_${prefix}`));
  setDefault("PPID_POSTGRES_USER", "ppid");
  setDefault("PPID_POSTGRES_PASSWORD", randomToken(32));
  setDefault("PPID_POSTGRES_DB", "ppid");
  setDefault("PPID_ADMIN_USERNAME", `ppid-admin-${prefix}`);
  setDefault("PPID_ADMIN_PASSWORD", randomToken(24));
  setDefault("FIRST_ADMIN_USERNAME", get("PPID_ADMIN_USERNAME"));
  setDefault("FIRST_ADMIN_PASSWORD", get("PPID_ADMIN_PASSWORD"));
  setDefault("SECRET_KEY", randomToken(48));
  setDefault("CORS_ORIGINS", `${ppidWebUrl},${ppidApiUrl}`);
  setDefault("COOKIE_SECURE", "false");
  setDefault("COOKIE_SAMESITE", "lax");
  setDefault("PPID_INTEGRATION_RATE_PER_MINUTE", "1000");
  setDefault("PPID_INTEGRATION_BURST", "1000");
  setDefault("PPID_MCP_RATE_LIMIT_PER_MINUTE", "1000");
  setDefault("PPID_MCP_ALLOWED_ORIGINS", "");
  setDefault("DUKCAPIL_ADMIN_ORIGINS", dukcapilApiUrl);
  setDefault("DUKCAPIL_COOKIE_SECURE", "false");
  setDefault("DUKCAPIL_MCP_ALLOWED_ORIGINS", "");
  setDefault("DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE", "100");
  setDefault("DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE", "1000");
  setDefault("DPMPTSP_ADMIN_ORIGINS", dpmptspApiUrl);
  setDefault("DPMPTSP_COOKIE_SECURE", "false");
  setDefault("DPMPTSP_MCP_ALLOWED_ORIGINS", "");
  setDefault("DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE", "100");
  setDefault("DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE", "1000");
  setDefault("WORKER_POLL_INTERVAL_MS", "500");
  setDefault("GOV_AGENT_MCP_APPS_ENABLED", "true");
  setDefault("GOV_AGENT_FORM_ENABLED", "true");
  setDefault("GOV_AGENT_FORM_AI_ENABLED", "true");

  setDefault("E2E_SYNTHETIC_RUN_ID", prepared.identity.runKey);
  setDefault("E2E_PLATFORM_WEB_URL", platformWebUrl);
  setDefault("E2E_PLATFORM_API_URL", platformApiUrl);
  setDefault("E2E_PPID_WEB_URL", ppidWebUrl);
  setDefault("E2E_PPID_API_URL", ppidApiUrl);
  setDefault("E2E_PPID_MCP_URL", ppidMcpUrl);
  setDefault("E2E_DUKCAPIL_API_URL", dukcapilApiUrl);
  setDefault("E2E_DUKCAPIL_MCP_URL", dukcapilMcpUrl);
  setDefault("E2E_DPMPTSP_API_URL", dpmptspApiUrl);
  setDefault("E2E_DPMPTSP_MCP_URL", dpmptspMcpUrl);
  setDefault("E2E_STATE_FILE", path.join(prepared.paths.runtimeDir, "e2e-state.json"));
  setDefault("E2E_DB_HOST", "127.0.0.1");
  setDefault("E2E_DB_PORT", get("PLATFORM_DB_PORT", "15432"));
  setDefault("E2E_DB_USER", get("POSTGRES_USER"));
  setDefault("E2E_DB_PASSWORD", get("POSTGRES_PASSWORD"));
  setDefault("E2E_DB_NAME", get("POSTGRES_DB"));
  setDefault("E2E_PLATFORM_ADMIN_EMAIL", get("BOOTSTRAP_ADMIN_EMAIL"));
  setDefault("E2E_PLATFORM_ADMIN_PASSWORD", get("BOOTSTRAP_ADMIN_PASSWORD"));
  setDefault("E2E_PLATFORM_ADMIN_NAME", get("BOOTSTRAP_ADMIN_NAME", "Staging Admin"));
  setDefault("E2E_PPID_ADMIN_USERNAME", get("PPID_ADMIN_USERNAME"));
  setDefault("E2E_PPID_ADMIN_PASSWORD", get("PPID_ADMIN_PASSWORD"));
  setDefault("E2E_PPID_INTEGRATION_TOKEN", get("PPID_INTEGRATION_TOKEN"));
  setDefault("E2E_PPID_MCP_TOKEN", get("PPID_MCP_ACCESS_TOKEN"));
  setDefault("E2E_DUKCAPIL_ADMIN_USERNAME", get("DUKCAPIL_ADMIN_USERNAME"));
  setDefault("E2E_DUKCAPIL_ADMIN_PASSWORD", get("DUKCAPIL_ADMIN_PASSWORD"));
  setDefault("E2E_DUKCAPIL_INTEGRATION_TOKEN", get("DUKCAPIL_INTEGRATION_TOKEN"));
  setDefault("E2E_DUKCAPIL_MCP_TOKEN", get("DUKCAPIL_MCP_ACCESS_TOKEN"));
  setDefault("E2E_DPMPTSP_ADMIN_USERNAME", get("DPMPTSP_ADMIN_USERNAME"));
  setDefault("E2E_DPMPTSP_ADMIN_PASSWORD", get("DPMPTSP_ADMIN_PASSWORD"));
  setDefault("E2E_DPMPTSP_INTEGRATION_TOKEN", get("DPMPTSP_INTEGRATION_TOKEN"));
  setDefault("E2E_DPMPTSP_MCP_TOKEN", get("DPMPTSP_MCP_ACCESS_TOKEN"));
  setDefault("E2E_INSTITUTION_ADMIN_EMAIL", get("BOOTSTRAP_ADMIN_EMAIL"));
  setDefault("E2E_INSTITUTION_ADMIN_PASSWORD", get("BOOTSTRAP_ADMIN_PASSWORD"));
  setDefault("E2E_INSTITUTION_ADMIN_NAME", "Staging Admin");
  setDefault("STAGING_OLLAMA_TAGS_URL", STAGING_OLLAMA_TAGS_URL);

  const entries = Object.entries(e)
    .filter(([key]) => /^[A-Z0-9_]+$/.test(key))
    .sort(([left], [right]) => left.localeCompare(right));
  const content = `${entries.map(([key, value]) => `${key}=${quoteEnvValue(value)}`).join("\n")}\n`;
  const envFile = prepared.environment.envFile;
  if (typeof envFile === "string" && envFile.length > 0) {
    atomicWriteFile(envFile, content, { mode: 0o600 });
    if (envFile.endsWith(".env")) {
      atomicWriteFile(envFile.replace(/\.env$/, ".ai-plane.env"), content, { mode: 0o600 });
    }
  }
  prepared.environment.env = e;
}

export interface HostWorkerOptions {
  config: BrokerConfig;
  signingKey: string;
  env: NodeJS.ProcessEnv;
  runKey: string;
  stateRoot: string;
  dependencies?: HostWorkerDependencies | undefined;
}

async function waitForLaunchedState(
  stateRoot: string,
  runKey: string,
  now: () => Date,
  dependencies: HostWorkerDependencies,
): Promise<BrokerRunState> {
  const store = new BrokerStateStore(stateRoot, () => now());
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
      }));
  const timeoutMs = dependencies.stateWaitTimeoutMs ?? 30_000;
  const startedMs = Date.now();
  for (;;) {
    const current = store.read(runKey);
    if (current) {
      if (current.status === "launched" || current.status === "evidence-ready") return current;
      if (current.status === "failed" || current.status === "cleaned") {
        throw new BrokerError(`State broker sudah berstatus ${current.status}`);
      }
    }
    if (Date.now() - startedMs >= timeoutMs) {
      throw new BrokerError("Waktu tunggu state broker launched habis");
    }
    await sleep(50);
  }
}

function guestFailureDigest(runKey: string): string {
  return stableDigest({ schemaVersion: 1, runKey, result: "failure" });
}

export async function runHostWorker(options: HostWorkerOptions): Promise<HostWorkerResult | null> {
  const deps = options.dependencies ?? {};
  const config = options.config;
  const now = deps.now ?? (() => new Date());
  const runKey = assertHostWorkerRunKey(options.runKey);
  if (path.resolve(options.stateRoot) !== path.resolve(config.stateRoot)) {
    throw new BrokerError("stateRoot host worker tidak cocok dengan konfigurasi broker");
  }
  const paths = hostWorkerPaths(config.stateRoot, runKey);
  ensureDir(paths.runDir, 0o700);
  const startedAt = now().toISOString();
  if (!acquireWorkerLock(paths, deps, runKey, config.stateRoot, startedAt)) {
    return null;
  }
  let existing: HostWorkerResult | null = null;
  try {
    existing = readHostWorkerResultFile(config.stateRoot, runKey);
  } catch {
    existing = null;
  }
  if (existing !== null) {
    releaseWorkerFiles(paths);
    return existing;
  }
  const processIdentity = currentProcessIdentity();
  atomicWriteJson(
    paths.workerPidFile,
    {
      schemaVersion: 2,
      pid: process.pid,
      runKey,
      stateRoot: config.stateRoot,
      startedAt,
      bootId: processIdentity?.bootId ?? null,
      startTimeTicks: processIdentity?.startTimeTicks ?? null,
    },
    0o600,
  );
  const logLines: string[] = [];
  const log = (message: string): void => {
    const line = `[host-worker] ${message}`;
    logLines.push(line);
    const logger = deps.logger ?? ((text: string) => process.stdout.write(`${text}\n`));
    try {
      logger(line);
    } catch {
      void 0;
    }
  };

  let state: BrokerRunState | null = null;
  let assignmentDigest: string | null = null;
  let checks: Array<{ name: string; result: string }> = [];
  let evidenceDigest: string | null = null;
  let resultStatus: "success" | "failure";
  let errorText: string | undefined;
  let tokenForSanitize = "";

  try {
    state = await waitForLaunchedState(config.stateRoot, runKey, now, deps);
    if (!state.receiverVm || !state.gpuRuntime) {
      throw new BrokerError("State broker belum mengikat VM penerima dan runtime GPU");
    }
    log(`run ${runKey} dimulai`);
    const provisioningRead = readRunnerProvisioningRecord({
      stateRoot: config.stateRoot,
      runKey,
      signingKey: options.signingKey,
      now,
    });
    if (!provisioningRead.ok || !provisioningRead.record) {
      throw new BrokerError(
        `Rekaman provisioning tidak valid: ${provisioningRead.errors.join("; ")}`,
      );
    }
    const provisioning = provisioningRead.record;
    validateProvisioningForState(config, state, provisioning);

    const token = await (deps.getGitHubToken ?? resolveVerifierToken)({
      config,
      env: options.env,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      now,
    });
    tokenForSanitize = token;
    const expected = expectationFromProvisioning(provisioning);
    if (expected.jobName !== config.stagingJobName) {
      throw new BrokerError("Nama job staging provisioning tidak cocok dengan konfigurasi");
    }
    const waitAssignment = deps.waitForAssignment ?? waitForRunnerAssignment;
    const assignmentResult = await waitAssignment({
      expected,
      provisioning,
      token,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.apiUrl ? { apiUrl: deps.apiUrl } : {}),
      timeoutMs: config.assignmentTimeoutMs,
      ...(deps.pollIntervalMs !== undefined ? { pollIntervalMs: deps.pollIntervalMs } : {}),
      ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      now: () => now().getTime(),
    });
    if (!assignmentResult.ok || !assignmentResult.assignment) {
      const reason = `Verifikasi penugasan runner gagal: ${assignmentResult.errors.join("; ")}`;
      writeAssignmentFailureEvidence({
        config,
        state,
        signingKey: options.signingKey,
        now,
        ...(assignmentResult.assignment ? { assignment: assignmentResult.assignment } : {}),
        reason,
      });
      throw new BrokerError(reason);
    }
    const assignment = assignmentResult.assignment;
    if (
      assignment.jobId !== state.stagingJobId ||
      assignment.runnerId !== state.runnerId ||
      assignment.runnerName !== `gemastik-${state.runnerLabel}` ||
      assignment.runnerLabel !== state.runnerLabel ||
      assignment.candidateSha !== state.candidateSha ||
      assignment.mainSha !== state.expectedMainSha
    ) {
      const reason = "Penugasan runner tidak cocok dengan identitas state broker";
      writeAssignmentFailureEvidence({
        config,
        state,
        signingKey: options.signingKey,
        now,
        assignment,
        reason,
      });
      throw new BrokerError(reason);
    }
    assignmentDigest = assignment.assignmentDigest;
    const evidencePayload = {
      schemaVersion: 1 as const,
      runId: state.runId,
      runAttempt: state.runAttempt,
      runKey: state.runKey,
      mainSha: state.expectedMainSha,
      candidateSha: state.candidateSha,
      repositoryId: state.repositoryId,
      repositoryFullName: state.repository,
      workflowPath: config.workflowPath,
      event: assignment.event,
      ref: assignment.ref,
      jobName: config.stagingJobName,
      jobId: assignment.jobId,
      runnerId: state.runnerId,
      runnerName: `gemastik-${state.runnerLabel}`,
      runnerLabel: state.runnerLabel,
      receiverVmName: state.receiverVm.vmName,
      receiverVmId: state.receiverVm.vmId,
      gpuRuntimeName: state.gpuRuntime.runtimeName,
      assignmentDigest: assignment.assignmentDigest,
      ok: true,
      verifiedAt: assignment.verifiedAt,
    };
    writeRunnerAssignmentEvidence({
      stateRoot: config.stateRoot,
      signingKey: options.signingKey,
      payload: evidencePayload,
    });
    const assignmentCheck = verifyRunnerAssignmentEvidenceFile({
      stateRoot: config.stateRoot,
      runKey,
      signingKey: options.signingKey,
      expected: {
        runId: state.runId,
        runAttempt: state.runAttempt,
        mainSha: state.expectedMainSha,
        candidateSha: state.candidateSha,
      },
    });
    if (!assignmentCheck.ok) {
      throw new BrokerError(
        `Bukti penugasan runner tidak dapat diverifikasi: ${assignmentCheck.errors.join("; ")}`,
      );
    }
    log("penugasan runner terverifikasi");

    if (existsSync(paths.candidateStageDir)) {
      if (!pathInside(paths.runDir, paths.candidateStageDir)) {
        throw new BrokerError("Direktori kandidat sementara keluar dari direktori run");
      }
      rmSync(paths.candidateStageDir, { recursive: true, force: true });
    }
    mkdirSync(paths.candidateStageDir, { recursive: true, mode: 0o700 });
    const materialize = deps.materializeCandidate ?? defaultMaterializeCandidate;
    await materialize({
      config,
      state,
      provisioning,
      token,
      targetDir: paths.candidateStageDir,
      env: options.env,
    });

    const ports = await (deps.allocatePorts ?? allocateStagingLoopbackPorts)();
    const hostIp = await (deps.resolveHostIp ?? (() => resolveStagingOllamaHostIp(options.env)))();
    const createPrepared = deps.createPreparedRun ?? createPreparedRun;
    const prepared = createPrepared({
      stateRoot: config.stateRoot,
      workRoot: config.workRoot,
      repoRoot: paths.candidateStageDir,
      cacheRoot: config.cacheRoot ?? undefined,
      modelStorageRoot: config.modelStorageRoot ?? undefined,
      runId: state.runId,
      runAttempt: state.runAttempt,
      sha: state.candidateSha,
      baseSha: state.expectedMainSha,
      mode: state.mode,
      ttlMs: config.leaseTtlMs,
      hostLockTtlMs: config.hostLockTtlMs,
      owner: brokerOwner(runKey),
      ports,
      hostIp,
      now: () => now(),
      allowedExistingRunRootEntries: [state.receiverVm.vmName],
      ...(deps.commandRunner ? { runner: deps.commandRunner } : {}),
    });
    if (!existsSync(paths.candidateStageDir)) {
      throw new BrokerError("Direktori kandidat staging tidak tersedia setelah checkout");
    }

    (deps.prepareRuntimeEnvironment ?? augmentStagingRuntimeEnvironment)(prepared);
    const runtimeGid = runtimeGidFromEnv(options.env);
    const provisionPrepared = deps.provisionPreparedRun ?? provisionPreparedRun;
    const provisioned = provisionPrepared(prepared, {
      stateRoot: config.stateRoot,
      backend: deps.runtimeBackend ?? createDockerRuntimeBackend({ deferComposeStart: true }),
      runner: deps.commandRunner ?? defaultCommandRunner,
      gpu: {
        requiredDeviceIds: config.gpuDevices,
        minFreeMemoryMiB: deps.minGpuFreeMemoryMiB ?? HOST_MIN_GPU_FREE_MEMORY_MIB,
        waitTimeoutMs: deps.gpuWaitTimeoutMs ?? HOST_GPU_WAIT_TIMEOUT_MS,
        ...(deps.gpuProbe ? { probe: deps.gpuProbe } : {}),
      },
      repoRoot: paths.candidateStageDir,
      now: () => now(),
      releaseHostLockOnError: false,
    });
    log("runtime GPU staging siap");
    if (runtimeGid !== null) {
      prepareRootlessRuntimeAccess({
        stateRunDir: paths.runDir,
        candidateDir: paths.candidateStageDir,
        runRoot: provisioned.paths.runRoot,
        runtimeUid: runtimeUidFromEnv(options.env) ?? runtimeGid,
        runtimeGid,
        runKey,
      });
    }

    if (existsSync(paths.stagingSuiteResultFile)) {
      rmSync(paths.stagingSuiteResultFile, { force: true });
    }
    const dockerHost = options.env["DOCKER_HOST"];
    const runSuite = deps.runTrustedStagingSuite ?? runTrustedStagingSuite;
    const outcome = runSuite({
      runner: deps.commandRunner ?? defaultCommandRunner,
      controllerRoot: config.controllerRoot,
      candidateDir: paths.candidateStageDir,
      runRoot: provisioned.paths.runRoot,
      outputFile: paths.stagingSuiteResultFile,
      ...(state.mode === "warm" && typeof config.cacheRoot === "string"
        ? { buildCacheRoot: config.cacheRoot }
        : {}),
      inspectionContext: {
        stateRoot: config.stateRoot,
        inventoryFile: provisioned.inventoryFile,
        runKey,
        candidateSha: state.candidateSha,
        runRoot: provisioned.paths.runRoot,
      },
      identity: {
        runId: state.runId,
        runAttempt: state.runAttempt,
        mainSha: state.expectedMainSha,
        candidateSha: state.candidateSha,
        repositoryFullName: state.repository,
        repositoryId: state.repositoryId,
        correlationId: state.correlationId,
        mode: state.mode,
        assignmentDigest,
        receiverVmName: state.receiverVm.vmName,
        gpuRuntimeName: state.gpuRuntime.runtimeName,
      },
      ...(typeof dockerHost === "string" && dockerHost.startsWith("unix:///")
        ? { dockerHost }
        : {}),
      timeoutMs: HOST_WORKER_SUITE_TIMEOUT_MS,
    });
    checks = outcome.checks.map((entry) => ({ name: entry.name, result: entry.result }));
    if (
      outcome.error ||
      checks.length === 0 ||
      checks.some((entry) => entry.result !== "success")
    ) {
      persistStagingDiagnostics({
        sourceRunRoot: provisioned.paths.runRoot,
        stateRunDir: paths.runDir,
        secrets: [tokenForSanitize, options.signingKey].filter((entry) => entry.length > 0),
      });
    }
    if (outcome.error) throw new BrokerError(outcome.error);
    if (checks.length === 0 || checks.some((entry) => entry.result !== "success")) {
      const failed = checks.filter((entry) => entry.result !== "success");
      throw new BrokerError(
        failed.length > 0
          ? `Pemeriksaan suite tidak sukses: ${failed
              .map((entry) => `${entry.name}=${entry.result}`)
              .join(", ")}`
          : "Daftar pemeriksaan suite kosong",
      );
    }
    const rawEvidence = readStagingSuiteResultFile(config.stateRoot, runKey);
    const expectation = stagingExpectation(state, assignmentDigest);
    validateStagingEvidence(rawEvidence, expectation);
    evidenceDigest = stableDigest(rawEvidence);
    resultStatus = "success";
    log(`suite selesai untuk ${runKey}`);
  } catch (error) {
    resultStatus = "failure";
    errorText = sanitizeDiagnosticText(errorMessage(error), {
      secrets: [tokenForSanitize, options.signingKey].filter((entry) => entry.length > 0),
      maxLength: 4000,
    });
    log(`gagal: ${errorText}`);
    if (state === null) {
      try {
        state = new BrokerStateStore(config.stateRoot, () => now()).read(runKey);
      } catch {
        state = null;
      }
    }
  }

  const finishedAt = now().toISOString();
  const result: HostWorkerResult = {
    schemaVersion: 1,
    runKey,
    jobId: state?.stagingJobId ?? 0,
    candidateSha: state?.candidateSha ?? "",
    status: resultStatus,
    result: resultStatus,
    assignmentDigest,
    evidenceDigest,
    checks,
    ...(errorText !== undefined ? { error: errorText } : {}),
    startedAt,
    finishedAt,
  };
  const guestResult: GuestResultRecord = {
    type: "result",
    schemaVersion: GUEST_RESULT_SCHEMA_VERSION,
    runKey,
    jobId: state?.stagingJobId ?? 0,
    candidateSha: state?.candidateSha ?? "",
    result: resultStatus,
    evidenceDigest: evidenceDigest ?? guestFailureDigest(runKey),
  };
  try {
    ensureDir(path.dirname(paths.guestResultFile), 0o700);
    atomicWriteJson(paths.workerResultFile, result, 0o600);
    atomicWriteJson(paths.guestResultFile, guestResult, 0o600);
  } finally {
    releaseWorkerFiles(paths);
  }
  return result;
}

export function parseHostWorkerArgs(argv: readonly string[]): {
  runKey: string;
  stateRoot: string;
} {
  let runKey: string | undefined;
  let stateRoot: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--run-key" || arg === "--state-root") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new BrokerError(`Opsi ${arg} wajib memiliki nilai`);
      }
      if (arg === "--run-key") runKey = value;
      else stateRoot = value;
      index += 1;
      continue;
    }
    throw new BrokerError(`Argumen host worker tidak dikenal: ${arg}`);
  }
  if (!runKey) throw new BrokerError("Argumen --run-key wajib diisi");
  if (!stateRoot) throw new BrokerError("Argumen --state-root wajib diisi");
  assertHostWorkerRunKey(runKey);
  if (!path.isAbsolute(stateRoot) || /[\0\r\n]/.test(stateRoot)) {
    throw new BrokerError("Argumen --state-root wajib berupa path absolut");
  }
  return { runKey, stateRoot: path.normalize(stateRoot) };
}

function writeFatalWorkerResult(
  stateRoot: string,
  runKey: string,
  message: string,
  dependencies: HostWorkerDependencies,
): void {
  try {
    const paths = hostWorkerPaths(stateRoot, runKey);
    if (existsSync(paths.workerResultFile)) return;
    ensureDir(paths.runDir, 0o700);
    const now = dependencies.now ?? (() => new Date());
    const timestamp = now().toISOString();
    let state: BrokerRunState | null = null;
    try {
      state = new BrokerStateStore(stateRoot, () => now()).read(runKey);
    } catch {
      state = null;
    }
    const result: HostWorkerResult = {
      schemaVersion: 1,
      runKey,
      jobId: state?.stagingJobId ?? 0,
      candidateSha: state?.candidateSha ?? "",
      status: "failure",
      result: "failure",
      assignmentDigest: null,
      evidenceDigest: null,
      checks: [],
      error: message,
      startedAt: timestamp,
      finishedAt: timestamp,
    };
    const guest: GuestResultRecord = {
      type: "result",
      schemaVersion: GUEST_RESULT_SCHEMA_VERSION,
      runKey,
      jobId: state?.stagingJobId ?? 0,
      candidateSha: state?.candidateSha ?? "",
      result: "failure",
      evidenceDigest: guestFailureDigest(runKey),
    };
    ensureDir(path.dirname(paths.guestResultFile), 0o700);
    atomicWriteJson(paths.workerResultFile, result, 0o600);
    atomicWriteJson(paths.guestResultFile, guest, 0o600);
  } catch {
    void 0;
  }
}

export async function runHostWorkerCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  dependencies: HostWorkerDependencies = {},
): Promise<number> {
  let parsed: { runKey: string; stateRoot: string };
  try {
    parsed = parseHostWorkerArgs(argv);
  } catch (error) {
    process.stderr.write(`[host-worker] ${errorMessage(error)}\n`);
    return 2;
  }
  try {
    const configPath = env["GEMASTIK_BROKER_CONFIG"];
    if (typeof configPath !== "string" || configPath.length === 0) {
      throw new BrokerError("Variabel GEMASTIK_BROKER_CONFIG wajib diisi");
    }
    const loadConfig = dependencies.loadConfig ?? loadBrokerConfig;
    const config = loadConfig(path.resolve(configPath));
    if (path.resolve(config.stateRoot) !== path.resolve(parsed.stateRoot)) {
      throw new BrokerError("stateRoot argumen tidak cocok dengan konfigurasi broker");
    }
    const resolveKey = dependencies.resolveSigningKey ?? resolveBrokerSigningKey;
    const signingKey = resolveKey(config, env);
    const result = await runHostWorker({
      config,
      signingKey,
      env,
      runKey: parsed.runKey,
      stateRoot: parsed.stateRoot,
      dependencies,
    });
    if (result === null) return 0;
    return result.result === "success" ? 0 : 1;
  } catch (error) {
    const message = sanitizeDiagnosticText(errorMessage(error), { maxLength: 4000 });
    process.stderr.write(`[host-worker] ${message}\n`);
    writeFatalWorkerResult(parsed.stateRoot, parsed.runKey, message, dependencies);
    return 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  void runHostWorkerCli(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
