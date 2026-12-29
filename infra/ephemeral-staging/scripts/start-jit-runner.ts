import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  fail,
  isRecord,
  jsonOutput,
  parseArgs,
  requireArg,
  requirePositiveInteger,
  requireString,
} from "./lib/contracts.ts";

const RUN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const RUNNER_LABEL_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const LAUNCHER_SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_JIT_CONFIG_BYTES = 1024 * 1024;
const MAX_LAUNCHER_BYTES = 64 * 1024 * 1024;
const MAX_LAUNCHER_STDERR_BYTES = 64 * 1024;
const ALLOWED_ARG_KEYS = new Set([
  "run-key",
  "runner-id",
  "runner-label",
  "config-stdin",
  "launcher",
  "launcher-sha256",
]);

interface RunnerIdentity {
  runKey: string;
  runnerId: number;
  runnerLabel: string;
}

interface RunnerIdentityInput {
  runKey: unknown;
  runnerId: unknown;
  runnerLabel: unknown;
}

interface RunnerArgs extends RunnerIdentity {
  launcherPath: string;
  launcherSha256: string;
}

interface TrustedLauncher {
  launcherPath: string;
  launcherSha256: string;
  size: number;
}

interface LauncherSpawnOptions {
  shell: boolean;
  detached: boolean;
  windowsHide: boolean;
  stdio: ["pipe", "pipe", "pipe"];
  env: NodeJS.ProcessEnv;
}

interface LauncherStdin {
  on(event: "error", listener: (error: Error) => void): unknown;
  end(data: string, encoding: BufferEncoding): unknown;
}

interface LauncherStdout {
  resume(): unknown;
}

interface LauncherStderr {
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
}

interface LauncherChild {
  readonly pid?: number | undefined;
  readonly stdin: LauncherStdin | null | undefined;
  readonly stdout: LauncherStdout | null | undefined;
  readonly stderr: LauncherStderr | null | undefined;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number | null, signal: string | null) => void): unknown;
}

type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: LauncherSpawnOptions,
) => unknown;

interface LaunchReceiverVmOptions extends RunnerIdentityInput {
  jitConfig: unknown;
  launcherPath: unknown;
  launcherSha256?: unknown;
  spawnImpl?: SpawnImpl | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

interface StartJitRunnerDeps {
  stdin?: AsyncIterable<unknown> | undefined;
  spawnImpl?: SpawnImpl | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

function normalizeArgKey(key: string): string {
  return key.replace(/_/g, "-");
}

function findRawArg(
  args: ReadonlyMap<string, string | true>,
  key: string,
): string | true | undefined {
  for (const [rawKey, value] of args) {
    if (normalizeArgKey(rawKey) === key) return value;
  }
  return undefined;
}

function isErrorCode(error: unknown, code: string): boolean {
  return isRecord(error) && error["code"] === code;
}

function isLauncherChild(value: unknown): value is LauncherChild {
  if (!isRecord(value)) return false;
  if (typeof value["once"] !== "function") return false;
  const pid = value["pid"];
  if (pid !== undefined && typeof pid !== "number") return false;
  const stdin = value["stdin"];
  if (stdin !== undefined && stdin !== null) {
    if (!isRecord(stdin)) return false;
    if (typeof stdin["on"] !== "function" || typeof stdin["end"] !== "function") return false;
  }
  const stdout = value["stdout"];
  if (stdout !== undefined && stdout !== null) {
    if (!isRecord(stdout)) return false;
    if (typeof stdout["resume"] !== "function") return false;
  }
  const stderr = value["stderr"];
  if (stderr !== undefined && stderr !== null) {
    if (!isRecord(stderr)) return false;
    if (typeof stderr["on"] !== "function") return false;
  }
  return true;
}

export function validateRunnerIdentity(input: RunnerIdentityInput): RunnerIdentity {
  const key = requireString(input.runKey, "run_key");
  if (!RUN_KEY_PATTERN.test(key)) fail("run_key tidak valid");
  const id = requirePositiveInteger(input.runnerId, "runner_id");
  const label = requireString(input.runnerLabel, "runner_label");
  if (!RUNNER_LABEL_PATTERN.test(label)) fail("runner_label tidak valid");
  return { runKey: key, runnerId: id, runnerLabel: label };
}

export function parseRunnerArgs(argv: readonly string[]): RunnerArgs {
  const args = parseArgs(argv);
  const seen = new Set<string>();
  for (const [rawKey, value] of args) {
    const key = normalizeArgKey(rawKey);
    if (!ALLOWED_ARG_KEYS.has(key)) fail(`Argumen tidak diizinkan: --${rawKey}`);
    if (seen.has(key)) fail(`Argumen ganda: --${key}`);
    seen.add(key);
    if (key === "config-stdin") {
      if (value !== true) fail("Argumen --config-stdin wajib berupa flag tanpa nilai");
    } else if (typeof value !== "string" || value.length === 0) {
      fail(`Argumen --${key} wajib diisi`);
    }
  }
  if (findRawArg(args, "config-stdin") !== true) {
    fail("Argumen --config-stdin wajib diisi");
  }
  const identity = validateRunnerIdentity({
    runKey: requireArg(args, "run-key"),
    runnerId: requireArg(args, "runner-id"),
    runnerLabel: requireArg(args, "runner-label"),
  });
  const launcherPath = requireString(requireArg(args, "launcher"), "launcher");
  if (!isAbsolute(launcherPath) || /[\0\r\n]/.test(launcherPath)) {
    fail("launcher wajib berupa path absolut yang valid");
  }
  const launcherSha256 = requireString(requireArg(args, "launcher-sha256"), "launcher_sha256");
  if (!LAUNCHER_SHA256_PATTERN.test(launcherSha256)) {
    fail("launcher_sha256 wajib berupa digest SHA-256 heksadesimal 64 karakter huruf kecil");
  }
  return {
    ...identity,
    launcherPath: resolve(launcherPath),
    launcherSha256,
  };
}

export function verifyTrustedLauncher(input: {
  launcherPath: unknown;
  launcherSha256: unknown;
}): TrustedLauncher {
  if (
    typeof input.launcherPath !== "string" ||
    !isAbsolute(input.launcherPath) ||
    /[\0\r\n]/.test(input.launcherPath)
  ) {
    fail("launcher wajib berupa path absolut yang valid");
  }
  if (
    typeof input.launcherSha256 !== "string" ||
    !LAUNCHER_SHA256_PATTERN.test(input.launcherSha256)
  ) {
    fail("launcher_sha256 wajib berupa digest SHA-256 heksadesimal 64 karakter huruf kecil");
  }
  const resolvedPath = resolve(input.launcherPath);
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number;
  try {
    fd = openSync(resolvedPath, constants.O_RDONLY | noFollow);
  } catch (error) {
    if (isErrorCode(error, "ELOOP")) {
      fail("Launcher VM penerima tidak boleh berupa symlink");
    }
    fail("Launcher VM penerima yang dipin tidak tersedia");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("Launcher VM penerima harus berupa berkas reguler");
    if (process.platform !== "win32") {
      if ((stat.mode & 0o111) === 0) fail("Launcher VM penerima tidak dapat dieksekusi");
      if ((stat.mode & 0o022) !== 0) {
        fail("Launcher VM penerima tidak boleh dapat ditulis grup atau pengguna lain");
      }
    }
    if (stat.size <= 0 || stat.size > MAX_LAUNCHER_BYTES) {
      fail("Ukuran launcher VM penerima tidak valid");
    }
    const content = readFileSync(fd);
    const actual = createHash("sha256").update(content).digest("hex");
    const actualBuffer = Buffer.from(actual, "utf8");
    const expectedBuffer = Buffer.from(input.launcherSha256, "utf8");
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      fail("Digest launcher VM penerima tidak cocok dengan pin tepercaya");
    }
    return { launcherPath: resolvedPath, launcherSha256: actual, size: stat.size };
  } finally {
    try {
      closeSync(fd);
    } catch {
      void 0;
    }
  }
}

export function validateJitConfig(input: unknown): string {
  let text: string;
  if (Buffer.isBuffer(input)) {
    text = input.toString("utf8");
  } else if (typeof input === "string") {
    text = input;
  } else {
    fail("Konfigurasi JIT tidak valid");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_JIT_CONFIG_BYTES) {
    fail("Konfigurasi JIT melebihi batas ukuran");
  }
  const normalized = text.trim();
  if (normalized.length === 0 || !/^[\x21-\x7e]+$/.test(normalized)) {
    fail("Konfigurasi JIT tidak valid");
  }
  return normalized;
}

export async function readJitConfigFromStdin(
  stream: AsyncIterable<unknown> = process.stdin,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    let buffer: Buffer;
    if (Buffer.isBuffer(chunk)) {
      buffer = chunk;
    } else if (typeof chunk === "string") {
      buffer = Buffer.from(chunk, "utf8");
    } else {
      fail("Konfigurasi JIT tidak valid");
    }
    total += buffer.length;
    if (total > MAX_JIT_CONFIG_BYTES) {
      fail("Konfigurasi JIT melebihi batas ukuran");
    }
    chunks.push(buffer);
  }
  return validateJitConfig(Buffer.concat(chunks));
}

export function buildLauncherEnvironment(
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

export function buildLauncherArgs(identity: RunnerIdentityInput): string[] {
  const { runKey, runnerId, runnerLabel } = validateRunnerIdentity(identity);
  return [
    "--config-stdin",
    "--run-key",
    runKey,
    "--runner-id",
    String(runnerId),
    "--runner-label",
    runnerLabel,
  ];
}

function redactSecret(text: string, secret: string): string {
  if (!text) return "";
  if (!secret) return text;
  return text.split(secret).join("[REDACTED]");
}

export async function launchReceiverVm({
  runKey,
  runnerId,
  runnerLabel,
  jitConfig,
  launcherPath,
  spawnImpl = spawn,
  env = process.env,
}: LaunchReceiverVmOptions): Promise<{ pid: number | null }> {
  const identity = validateRunnerIdentity({ runKey, runnerId, runnerLabel });
  const secret = validateJitConfig(jitConfig);
  const command = requireString(launcherPath, "launcher");
  const launcherArgs = buildLauncherArgs(identity);
  const launcherEnv = buildLauncherEnvironment(env);
  if (typeof spawnImpl !== "function") fail("spawn tidak tersedia");
  return await new Promise((resolvePromise, rejectPromise) => {
    let rawChild: unknown;
    try {
      rawChild = spawnImpl(command, launcherArgs, {
        shell: false,
        detached: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: launcherEnv,
      });
    } catch (error) {
      rejectPromise(
        new Error(
          `Launcher VM penerima gagal dijalankan: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }
    if (!isLauncherChild(rawChild)) {
      rejectPromise(new Error("Launcher VM penerima tidak menghasilkan proses anak yang valid"));
      return;
    }
    const child = rawChild;
    let settled = false;
    let stderr = "";
    let stdinError: Error | null = null;
    const maxStderrBytes =
      MAX_LAUNCHER_STDERR_BYTES + Math.max(MAX_JIT_CONFIG_BYTES, Buffer.byteLength(secret, "utf8"));
    const rejectOnce = (error: Error): void => {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    };
    const resolveOnce = (value: { pid: number | null }): void => {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    };
    child.once("error", (error: Error) => {
      rejectOnce(
        new Error(
          `Launcher VM penerima gagal dijalankan: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    });
    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
        if (Buffer.byteLength(stderr, "utf8") < maxStderrBytes) {
          stderr += text;
          if (Buffer.byteLength(stderr, "utf8") > maxStderrBytes) {
            stderr = Buffer.from(stderr, "utf8").subarray(0, maxStderrBytes).toString("utf8");
          }
        }
      });
    }
    if (child.stdout && typeof child.stdout.resume === "function") child.stdout.resume();
    if (!child.stdin) {
      rejectOnce(new Error("Launcher VM penerima tidak mendukung kontrak stdin"));
      return;
    }
    child.stdin.on("error", (error: Error) => {
      stdinError = error;
    });
    child.stdin.end(secret, "utf8");
    child.once("close", (code: number | null, signal: string | null) => {
      if (signal) {
        rejectOnce(new Error(`Launcher VM penerima dihentikan oleh sinyal ${signal}`));
        return;
      }
      if (code !== 0) {
        const detail = redactSecret(stderr, secret).trim().slice(0, 2048);
        rejectOnce(
          new Error(
            detail
              ? `Launcher VM penerima gagal (kode ${String(code)}): ${detail}`
              : `Launcher VM penerima gagal (kode ${String(code)})`,
          ),
        );
        return;
      }
      if (stdinError) {
        rejectOnce(new Error("Pengiriman konfigurasi JIT ke launcher VM penerima gagal"));
        return;
      }
      resolveOnce({ pid: Number.isInteger(child.pid) ? (child.pid ?? null) : null });
    });
  });
}

export async function runStartJitRunner(
  argv: readonly string[],
  deps: StartJitRunnerDeps = {},
): Promise<{
  runKey: string;
  runnerId: number;
  runnerLabel: string;
  launcherSha256: string;
  launcherPid: number | null;
  started: true;
}> {
  const params = parseRunnerArgs(argv);
  const trusted = verifyTrustedLauncher(params);
  const jitConfig = await readJitConfigFromStdin(deps.stdin ?? process.stdin);
  const launched = await launchReceiverVm({
    ...params,
    launcherPath: trusted.launcherPath,
    launcherSha256: trusted.launcherSha256,
    jitConfig,
    spawnImpl: deps.spawnImpl ?? spawn,
    env: deps.env ?? process.env,
  });
  return {
    runKey: params.runKey,
    runnerId: params.runnerId,
    runnerLabel: params.runnerLabel,
    launcherSha256: trusted.launcherSha256,
    launcherPid: launched.pid,
    started: true,
  };
}

async function main(): Promise<void> {
  const result = await runStartJitRunner(process.argv.slice(2));
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[start-jit-runner] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
