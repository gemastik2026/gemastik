import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { pathInside } from "./util.ts";

export const DISPATCHER_COMMANDS = [
  "staging-reserve",
  "staging-broker",
  "jit-launcher",
  "staging-cancel",
  "staging-evidence",
  "staging-finalizer",
  "staging-release",
] as const;

export type DispatcherCommand = (typeof DISPATCHER_COMMANDS)[number];

export interface DispatcherChildProcess extends EventEmitter {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  once(event: "error", listener: (error: Error) => void): this;
  once(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
}

export interface DispatcherSpawnOptions {
  shell: false;
  stdio: ["pipe", "pipe", "pipe"];
  env: NodeJS.ProcessEnv;
  windowsHide: boolean;
}

export type SpawnDispatcherProcess = (
  command: string,
  args: readonly string[],
  options: DispatcherSpawnOptions,
) => DispatcherChildProcess;

function isDispatcherCommand(value: string): value is DispatcherCommand {
  for (const command of DISPATCHER_COMMANDS) {
    if (command === value) return true;
  }
  return false;
}

const PREVIEW_COMMANDS: ReadonlySet<DispatcherCommand> = new Set([
  "staging-reserve",
  "staging-cancel",
  "staging-release",
]);

const COMMAND_PATTERNS: ReadonlyArray<RegExp> = [
  /^~\/\.gemastik\/bin\/([a-z-]+)$/,
  /^\$HOME\/\.gemastik\/bin\/([a-z-]+)$/,
  /^\/home\/[A-Za-z0-9_.-]+\/\.gemastik\/bin\/([a-z-]+)$/,
  /^([a-z-]+)$/,
];

export function resolveStagingCommand(originalCommand: string | undefined): DispatcherCommand {
  if (typeof originalCommand !== "string" || originalCommand.length === 0) {
    throw new Error("Perintah SSH tidak disediakan");
  }
  if (originalCommand.length > 128 || /[\0\r\n]/.test(originalCommand)) {
    throw new Error("Perintah SSH tidak valid");
  }
  for (const pattern of COMMAND_PATTERNS) {
    const match = pattern.exec(originalCommand);
    if (!match) continue;
    const candidate = match[1];
    if (candidate !== undefined && isDispatcherCommand(candidate)) {
      return candidate;
    }
  }
  throw new Error("Perintah SSH tidak diizinkan");
}

export interface SshDispatcherOptions {
  originalCommand: string | undefined;
  home?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  stdin?: NodeJS.ReadableStream | undefined;
  stdout?: NodeJS.WritableStream | undefined;
  stderr?: NodeJS.WritableStream | undefined;
  spawnProcess?: SpawnDispatcherProcess | undefined;
}

function resolveHome(home: string): string {
  if (!path.isAbsolute(home) || /[\0\r\n]/.test(home)) {
    throw new Error("HOME dispatcher wajib path absolut");
  }
  return home;
}

function joinHome(home: string, ...parts: string[]): string {
  return home.startsWith("/") ? path.posix.join(home, ...parts) : path.join(home, ...parts);
}

function resolveReleaseFile(home: string, relative: string): string {
  const current = path.join(home, ".gemastik", "current");
  const root = path.join(home, ".gemastik");
  if (!existsSync(current)) throw new Error("Rilis aktif ~/.gemastik/current tidak ditemukan");
  const realRoot = realpathSync(root);
  const candidate = path.join(current, "lib", relative);
  if (!existsSync(candidate)) throw new Error(`Berkas dispatcher tidak ditemukan: ${relative}`);
  const realCandidate = realpathSync(candidate);
  if (!pathInside(realRoot, realCandidate)) {
    throw new Error("Berkas dispatcher keluar dari direktori instalasi");
  }
  if (!statSync(realCandidate).isFile()) {
    throw new Error("Berkas dispatcher bukan berkas reguler");
  }
  return realCandidate;
}

export function dispatcherEnvironment(input: {
  command: DispatcherCommand;
  home: string;
  env?: NodeJS.ProcessEnv | undefined;
}): NodeJS.ProcessEnv {
  const minimal: NodeJS.ProcessEnv = {
    HOME: input.home,
    PATH: "/usr/local/bin:/usr/bin:/bin",
    LANG: input.env?.["LANG"] ?? "C.UTF-8",
    NODE_NO_WARNINGS: "1",
  };
  if (PREVIEW_COMMANDS.has(input.command)) {
    minimal["GEMASTIK_PREVIEW_STATE_ROOT"] = joinHome(input.home, ".gemastik", "state");
    minimal["GEMASTIK_PREVIEW_CONTRACT"] = joinHome(
      input.home,
      ".gemastik",
      "config",
      "preview-contract.json",
    );
  }
  if (input.command === "jit-launcher") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const runtimeDir = input.env?.["XDG_RUNTIME_DIR"] ?? `/run/user/${String(uid)}`;
    minimal["XDG_RUNTIME_DIR"] = runtimeDir;
    minimal["DBUS_SESSION_BUS_ADDRESS"] = `unix:path=${runtimeDir}/bus`;
  }
  return minimal;
}

export async function runSshDispatcher(options: SshDispatcherOptions): Promise<number> {
  try {
    const command = resolveStagingCommand(options.originalCommand);
    const home = resolveHome(options.home ?? options.env?.["HOME"] ?? homedir());
    const script = PREVIEW_COMMANDS.has(command)
      ? resolveReleaseFile(home, path.join("scripts", "ephemeral-staging", "preview-cli.ts"))
      : resolveReleaseFile(home, path.join("scripts", "ephemeral-staging", "broker-entry.ts"));
    const spawnProcess: SpawnDispatcherProcess = options.spawnProcess ?? spawn;
    const spawnCommand = command === "jit-launcher" ? "/usr/bin/systemd-run" : process.execPath;
    const spawnArgs =
      command === "jit-launcher"
        ? ["--user", "--scope", "--quiet", "--", process.execPath, script, command]
        : [script, command];
    const child = spawnProcess(spawnCommand, spawnArgs, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      env: dispatcherEnvironment({ command, home, env: options.env }),
      windowsHide: true,
    });
    if (child.stdin === null || child.stdout === null || child.stderr === null) {
      throw new Error("Pipa proses dispatcher tidak tersedia");
    }
    const stdin = options.stdin ?? process.stdin;
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    stdin.pipe(child.stdin);
    child.stdout.pipe(stdout, { end: false });
    child.stderr.pipe(stderr, { end: false });
    return await new Promise<number>((resolve, reject) => {
      child.once("error", () => {
        reject(new Error("Gagal menjalankan perintah dispatcher"));
      });
      child.once("close", (code, signal) => {
        if (signal !== null) {
          resolve(1);
          return;
        }
        resolve(code ?? 1);
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    (options.stderr ?? process.stderr).write(`[ssh-dispatcher] ${message}\n`);
    return 2;
  }
}

async function main(): Promise<void> {
  process.exitCode = await runSshDispatcher({
    originalCommand: process.env["SSH_ORIGINAL_COMMAND"],
    home: process.env["HOME"],
    env: process.env,
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
