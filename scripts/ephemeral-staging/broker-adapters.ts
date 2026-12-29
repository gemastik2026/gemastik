import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import process from "node:process";
import type { BrokerConfig } from "./broker-config.ts";
import type { BrokerInventoryResource } from "./broker-evidence.ts";
import { BrokerError } from "./broker-request.ts";
import type {
  ProvisionRequest,
  StagingEvidenceRequest,
  FinalizeRequest,
} from "./broker-request.ts";
import type { BrokerRunState } from "./broker-state.ts";
import type { SignedRunnerProvisioningRecord } from "./assignment.ts";
import {
  createJitReceiverVm,
  validateJitReceiverVmSpec,
  verifyObservedReceiverVm,
} from "./isolation.ts";
import type {
  GpuRuntimeSpec,
  JitReceiverVmSpec,
  ReceiverVmHandle,
  RunnerVmController,
  ValidationResult,
} from "./isolation.ts";
import { isRecord } from "./util.ts";

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
const RUNNER_LABEL_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_JIT_CONFIG_BYTES = 1024 * 1024;
const MAX_LAUNCHER_BYTES = 64 * 1024 * 1024;
const MAX_LAUNCHER_STDERR_BYTES = 64 * 1024;

export interface BrokerLauncherLaunchInput {
  spec: JitReceiverVmSpec;
  jitConfig: string;
  runKey: string;
  runnerId: number;
  runnerLabel: string;
}

export interface BrokerLauncherAdapter {
  launch(input: BrokerLauncherLaunchInput): Promise<{
    handle: ReceiverVmHandle;
    observed: unknown;
  }>;
  destroy(handle: ReceiverVmHandle, runKey: string): Promise<ValidationResult>;
}

export interface BrokerSupervisorPreflightInput {
  config: BrokerConfig;
  request: ProvisionRequest;
  now: Date;
}

export interface BrokerSupervisorPreflightResult {
  ok: boolean;
  errors: string[];
}

export interface BrokerSupervisorDispatchInput {
  config: BrokerConfig;
  state: BrokerRunState;
  receiverVm: JitReceiverVmSpec;
  gpuRuntime: GpuRuntimeSpec;
  provisioning: SignedRunnerProvisioningRecord;
}

export interface BrokerSupervisorEvidenceInput {
  config: BrokerConfig;
  state: BrokerRunState;
  request: StagingEvidenceRequest;
}

export interface BrokerSupervisorCleanupInput {
  config: BrokerConfig;
  request: FinalizeRequest;
  state: BrokerRunState | null;
  protectedPaths: string[];
}

export interface BrokerSupervisorCleanupResult {
  ok: boolean;
  removed: BrokerInventoryResource[];
  discovered: BrokerInventoryResource[];
  residue: string[];
  protectedIntact: boolean;
}

export interface BrokerSupervisorAdapter {
  preflight(input: BrokerSupervisorPreflightInput): Promise<BrokerSupervisorPreflightResult>;
  dispatch(input: BrokerSupervisorDispatchInput): Promise<{ handle: string }>;
  collectStagingEvidence(input: BrokerSupervisorEvidenceInput): Promise<unknown>;
  cleanup(input: BrokerSupervisorCleanupInput): Promise<BrokerSupervisorCleanupResult>;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function validateJitConfig(value: string): string {
  if (typeof value !== "string" || value.length === 0) fail("Konfigurasi JIT tidak valid");
  if (Buffer.byteLength(value, "utf8") > MAX_JIT_CONFIG_BYTES) {
    fail("Konfigurasi JIT melebihi batas ukuran");
  }
  if (!/^[\x21-\x7e]+$/.test(value)) fail("Konfigurasi JIT tidak valid");
  return value;
}

export function createControllerLauncherAdapter(
  controller: RunnerVmController,
): BrokerLauncherAdapter {
  return {
    launch(input: BrokerLauncherLaunchInput) {
      try {
        if (typeof input.runKey !== "string" || !RUN_KEY_PATTERN.test(input.runKey)) {
          fail("runKey launcher tidak valid");
        }
        if (
          typeof input.runnerLabel !== "string" ||
          !RUNNER_LABEL_PATTERN.test(input.runnerLabel)
        ) {
          fail("runnerLabel launcher tidak valid");
        }
        const specResult = validateJitReceiverVmSpec(input.spec);
        if (!specResult.ok) fail(specResult.errors.join("; "));
        if (input.spec.runKey !== input.runKey || input.spec.runnerLabel !== input.runnerLabel) {
          fail("Spesifikasi VM penerima tidak cocok dengan identitas launcher");
        }
        const jitConfig = validateJitConfig(input.jitConfig);
        const created = createJitReceiverVm(controller, input.spec, jitConfig);
        const verification = verifyObservedReceiverVm({
          handle: created.handle,
          spec: input.spec,
          observed: created.observed,
        });
        if (!verification.ok) {
          const destroyed = controller.destroyReceiverVm(created.handle);
          const suffix = destroyed.ok
            ? ""
            : `; pemusnahan VM gagal: ${destroyed.errors.join("; ")}`;
          fail(`${verification.errors.join("; ")}${suffix}`);
        }
        return Promise.resolve({ handle: created.handle, observed: created.observed });
      } catch (error) {
        return Promise.reject(
          error instanceof BrokerError
            ? error
            : new BrokerError(error instanceof Error ? error.message : String(error)),
        );
      }
    },
    destroy(handle: ReceiverVmHandle, runKey: string) {
      try {
        if (!handle.vmName.includes(runKey)) {
          return Promise.resolve({ ok: false, errors: ["VM penerima bukan milik runKey ini"] });
        }
        return Promise.resolve(controller.destroyReceiverVm(handle));
      } catch (error) {
        return Promise.resolve({
          ok: false,
          errors: [error instanceof Error ? error.message : String(error)],
        });
      }
    },
  };
}

export function verifyPinnedExecutable(options: { launcherPath: string; launcherSha256: string }): {
  launcherPath: string;
  launcherSha256: string;
  size: number;
} {
  if (
    typeof options.launcherPath !== "string" ||
    !isAbsolute(options.launcherPath) ||
    /[\0\r\n]/.test(options.launcherPath)
  ) {
    fail("launcher wajib berupa path absolut yang valid");
  }
  if (typeof options.launcherSha256 !== "string" || !SHA256_PATTERN.test(options.launcherSha256)) {
    fail("launcherSha256 wajib berupa digest SHA-256 64 karakter heksadesimal");
  }
  const resolvedPath = resolve(options.launcherPath);
  let fd: number | undefined;
  try {
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    try {
      fd = openSync(resolvedPath, constants.O_RDONLY | noFollow);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ELOOP"
      ) {
        fail("Launcher tepercaya tidak boleh berupa symlink");
      }
      fail("Launcher tepercaya tidak dapat dibaca");
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("Launcher tepercaya harus berupa berkas reguler");
    if (process.platform === "win32") {
      const linkStat = lstatSync(resolvedPath);
      if (linkStat.isSymbolicLink()) fail("Launcher tepercaya tidak boleh berupa symlink");
      if (!linkStat.isFile()) fail("Launcher tepercaya harus berupa berkas reguler");
    }
    if (process.platform !== "win32") {
      if ((stat.mode & 0o111) === 0) fail("Launcher tepercaya tidak dapat dieksekusi");
      if ((stat.mode & 0o022) !== 0) {
        fail("Launcher tepercaya tidak boleh dapat ditulis grup atau pengguna lain");
      }
    }
    if (stat.size <= 0 || stat.size > MAX_LAUNCHER_BYTES) {
      fail("Ukuran launcher tepercaya tidak valid");
    }
    const content = readFileSync(fd);
    const actual = createHash("sha256").update(content).digest("hex");
    const actualBuffer = Buffer.from(actual, "utf8");
    const expectedBuffer = Buffer.from(options.launcherSha256, "utf8");
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      fail("Digest launcher tepercaya tidak cocok dengan pin");
    }
    return { launcherPath: resolvedPath, launcherSha256: actual, size: stat.size };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function buildPinnedLauncherEnvironment(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (typeof sourceEnv["PATH"] === "string" && sourceEnv["PATH"].length > 0) {
    env["PATH"] = sourceEnv["PATH"];
  }
  if (typeof sourceEnv["SystemRoot"] === "string" && sourceEnv["SystemRoot"].length > 0) {
    env["SystemRoot"] = sourceEnv["SystemRoot"];
  }
  return env;
}

function buildPinnedLauncherArgs(input: {
  runKey: string;
  runnerId: number;
  runnerLabel: string;
}): string[] {
  return [
    "--config-stdin",
    "--run-key",
    input.runKey,
    "--runner-id",
    String(input.runnerId),
    "--runner-label",
    input.runnerLabel,
  ];
}

function redactSecret(text: string, secret: string): string {
  if (!text) return "";
  if (!secret) return text;
  return text.split(secret).join("[REDACTED]");
}

export async function launchPinnedProcess(options: {
  runKey: string;
  runnerId: number;
  runnerLabel: string;
  jitConfig: string;
  launcherPath: string;
  launcherSha256: string;
  spawnImpl?: typeof spawn;
  env?: NodeJS.ProcessEnv;
}): Promise<{ pid: number | null; launcherSha256: string }> {
  if (typeof options.runKey !== "string" || !RUN_KEY_PATTERN.test(options.runKey)) {
    fail("runKey launcher tidak valid");
  }
  if (
    typeof options.runnerId !== "number" ||
    !Number.isSafeInteger(options.runnerId) ||
    options.runnerId <= 0
  ) {
    fail("runnerId launcher tidak valid");
  }
  if (typeof options.runnerLabel !== "string" || !RUNNER_LABEL_PATTERN.test(options.runnerLabel)) {
    fail("runnerLabel launcher tidak valid");
  }
  const secret = validateJitConfig(options.jitConfig);
  const trusted = verifyPinnedExecutable(options);
  const spawnImpl = options.spawnImpl ?? spawn;
  const args = buildPinnedLauncherArgs(options);
  const env = buildPinnedLauncherEnvironment(options.env ?? process.env);
  return await new Promise<{ pid: number | null; launcherSha256: string }>(
    (resolvePromise, rejectPromise) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnImpl(trusted.launcherPath, args, {
          shell: false,
          detached: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env,
        });
      } catch (error) {
        rejectPromise(
          new BrokerError(
            `Launcher tepercaya gagal dijalankan: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return;
      }
      let settled = false;
      let stderr = "";
      let stdinError: Error | null = null;
      const reject = (message: string): void => {
        if (settled) return;
        settled = true;
        rejectPromise(new BrokerError(message));
      };
      const resolveResult = (value: { pid: number | null; launcherSha256: string }): void => {
        if (settled) return;
        settled = true;
        resolvePromise(value);
      };
      child.once("error", (error: Error) => {
        reject(`Launcher tepercaya gagal dijalankan: ${error.message}`);
      });
      child.stderr.on("data", (chunk: Buffer | string) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
        if (Buffer.byteLength(stderr, "utf8") < MAX_LAUNCHER_STDERR_BYTES) {
          stderr += text;
          if (Buffer.byteLength(stderr, "utf8") > MAX_LAUNCHER_STDERR_BYTES) {
            stderr = Buffer.from(stderr, "utf8")
              .subarray(0, MAX_LAUNCHER_STDERR_BYTES)
              .toString("utf8");
          }
        }
      });
      child.stdout.resume();
      child.stdin.on("error", (error: Error) => {
        stdinError = error;
      });
      child.stdin.end(secret, "utf8");
      child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        if (signal) {
          reject(`Launcher tepercaya dihentikan oleh sinyal ${signal}`);
          return;
        }
        if (code !== 0) {
          const detail = redactSecret(stderr, secret).trim().slice(0, 2048);
          reject(
            detail
              ? `Launcher tepercaya gagal (kode ${String(code)}): ${detail}`
              : `Launcher tepercaya gagal (kode ${String(code)})`,
          );
          return;
        }
        if (stdinError) {
          reject("Pengiriman konfigurasi JIT ke launcher tepercaya gagal");
          return;
        }
        resolveResult({
          pid: typeof child.pid === "number" && Number.isInteger(child.pid) ? child.pid : null,
          launcherSha256: trusted.launcherSha256,
        });
      });
    },
  );
}

export function createFailClosedSupervisorAdapter(reason: string): BrokerSupervisorAdapter {
  const message = reason || "Adapter supervisor host belum dipasang";
  return {
    preflight() {
      return Promise.resolve({ ok: false, errors: [message] });
    },
    dispatch() {
      return Promise.reject(new BrokerError(`${message}: dispatch supervisor ditolak`));
    },
    collectStagingEvidence() {
      return Promise.reject(new BrokerError(`${message}: bukti staging tidak tersedia`));
    },
    cleanup() {
      return Promise.resolve({
        ok: false,
        removed: [],
        discovered: [],
        residue: [`adapter-supervisor:${message}`],
        protectedIntact: false,
      });
    },
  };
}

export function createBrokerSupervisorAdapter(handlers: {
  preflight: BrokerSupervisorAdapter["preflight"];
  dispatch: BrokerSupervisorAdapter["dispatch"];
  collectStagingEvidence: BrokerSupervisorAdapter["collectStagingEvidence"];
  cleanup: BrokerSupervisorAdapter["cleanup"];
}): BrokerSupervisorAdapter {
  return {
    preflight: (input) => handlers.preflight(input),
    dispatch: (input) => handlers.dispatch(input),
    collectStagingEvidence: (input) => handlers.collectStagingEvidence(input),
    cleanup: (input) => handlers.cleanup(input),
  };
}

export function isBrokerLauncherAdapter(value: unknown): value is BrokerLauncherAdapter {
  return (
    isRecord(value) &&
    typeof value["launch"] === "function" &&
    typeof value["destroy"] === "function"
  );
}

export function isBrokerSupervisorAdapter(value: unknown): value is BrokerSupervisorAdapter {
  return (
    isRecord(value) &&
    typeof value["preflight"] === "function" &&
    typeof value["dispatch"] === "function" &&
    typeof value["collectStagingEvidence"] === "function" &&
    typeof value["cleanup"] === "function"
  );
}
