import "server-only";

import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { accessSync, closeSync, constants as fsConstants, mkdirSync, openSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import { availableParallelism, constants as osConstants } from "node:os";
import { join } from "node:path";
import { sanitizeCreatorValue } from "./tools";
import {
  CREATOR_WORKSPACE_LIMITS,
  CreatorWorkspaceError,
  execShellInputSchema,
  type CreatorShellExecutionResult,
  type CreatorShellExecutor,
} from "./workspace-contracts";

export type CreatorSpawn = (argv: readonly string[], options: SpawnOptions) => ChildProcess;

export type CreatorKillProcessGroup = (pid: number, signal: NodeJS.Signals) => void;

export type CreatorKillProcessTreeAndWait = (pid: number) => Promise<void>;

export type CreatorOperationUsage = {
  storageBytes: number;
  processCount: number;
};

export type CreatorOperationUsageReader = (operationPath: string, pid: number) => Promise<CreatorOperationUsage>;

export type CreatorExecutorClock = {
  setTimeout: (handler: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type CreatorLaunchVerifier = (paths: {
  bwrapPath: string;
  prlimitPath: string;
  tasksetPath: string;
  runtimeRoot: string;
  toolkitRoot: string;
  seccompPath: string;
  operationPath: string;
}) => void;

export type CreatorResourceLimitApplier = (pid: number) => void;

export type PrlimitRunner = (pid: number) => void;

export type CreatorShellExecutorOptions = {
  spawn?: CreatorSpawn;
  killProcessGroup?: CreatorKillProcessGroup;
  killProcessTreeAndWait?: CreatorKillProcessTreeAndWait;
  clock?: CreatorExecutorClock;
  verifyLaunch?: CreatorLaunchVerifier;
  applyResourceLimits?: CreatorResourceLimitApplier;
  prlimitRunner?: PrlimitRunner;
  tasksetRunner?: (pid: number, cpuCores: number) => void;
  operationUsageReader?: CreatorOperationUsageReader;
  prepareOperationWorkspace?: (operationPath: string) => void;
  bwrapPath?: string;
  prlimitPath?: string;
  tasksetPath?: string;
  runtimeRoot?: string;
  toolkitRoot?: string;
  seccompPath?: string;
};

export const CREATOR_SHELL_DEFAULTS = {
  bwrapPath: "/usr/bin/bwrap",
  runtimeRoot: "/opt/creator-runtime",
  toolkitRoot: "/opt/skill-creator-toolkit",
  seccompPath: "/opt/creator-shell-seccomp.bpf",
} as const;

const defaultSpawn: CreatorSpawn = (argv, options) => spawn(argv[0]!, argv.slice(1), options);

const defaultKillProcessGroup: CreatorKillProcessGroup = (pid, signal) => {
  if (!Number.isInteger(pid) || pid <= 0) return;
  process.kill(-pid, signal);
};

function processTable(): Map<number, number> {
  const table = new Map<number, number>();
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return table;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const closingParen = stat.lastIndexOf(")");
      if (closingParen < 0) continue;
      const fields = stat.slice(closingParen + 2).split(" ");
      const ppid = Number(fields[1]);
      if (Number.isInteger(ppid) && ppid >= 0) table.set(Number(entry), ppid);
    } catch {
      // Processes can exit between /proc enumeration and stat reading.
    }
  }
  return table;
}

function descendantPids(rootPid: number, table = processTable()): number[] {
  const descendants: number[] = [];
  const pending = [rootPid];
  while (pending.length > 0) {
    const parent = pending.shift()!;
    for (const [pid, ppid] of table) {
      if (ppid !== parent || descendants.includes(pid)) continue;
      descendants.push(pid);
      pending.push(pid);
    }
  }
  return descendants;
}

async function waitForPidsToExit(pids: readonly number[], timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = pids.filter((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    if (remaining.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function defaultKillProcessTreeAndWait(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const table = processTable();
  const descendants = descendantPids(pid, table);
  const targets = [...new Set([pid, ...descendants])];
  if (!table.has(pid) && descendants.length === 0) return;
  if (table.has(pid)) {
    try { process.kill(-pid, "SIGSTOP"); } catch { /* group may already be gone */ }
  }
  for (const childPid of descendants) {
    try { process.kill(childPid, "SIGSTOP"); } catch { /* process may have exited */ }
  }
  try { process.kill(-pid, "SIGKILL"); } catch { /* group may already be gone */ }
  for (const childPid of descendants.reverse()) {
    try { process.kill(childPid, "SIGKILL"); } catch { /* process may have exited */ }
  }
  try { process.kill(pid, "SIGKILL"); } catch { /* process may have exited */ }
  await waitForPidsToExit(targets);
}

const defaultClock: CreatorExecutorClock = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const defaultVerifyLaunch: CreatorLaunchVerifier = ({ bwrapPath, prlimitPath, tasksetPath, runtimeRoot, toolkitRoot, seccompPath, operationPath }) => {
  try {
    accessSync(bwrapPath, fsConstants.X_OK);
    accessSync(prlimitPath, fsConstants.X_OK);
    accessSync(tasksetPath, fsConstants.X_OK);
    accessSync(runtimeRoot, fsConstants.F_OK);
    accessSync(toolkitRoot, fsConstants.R_OK);
    accessSync(seccompPath, fsConstants.R_OK);
    accessSync(operationPath, fsConstants.F_OK);
  } catch {
    throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Runtime shell tidak tersedia.");
  }
};

const CREATOR_PROCESS_LIMITS: ReadonlyArray<readonly [string, string]> = [
  ["--as", `${CREATOR_WORKSPACE_LIMITS.memoryBytes}:${CREATOR_WORKSPACE_LIMITS.memoryBytes}`],
  ["--nproc", `${CREATOR_WORKSPACE_LIMITS.processCount}:${CREATOR_WORKSPACE_LIMITS.processCount}`],
  ["--fsize", `${CREATOR_WORKSPACE_LIMITS.fileSizeBytes}:${CREATOR_WORKSPACE_LIMITS.fileSizeBytes}`],
  ["--nofile", `${CREATOR_WORKSPACE_LIMITS.openFileCount}:${CREATOR_WORKSPACE_LIMITS.openFileCount}`],
  ["--cpu", `${Math.ceil(CREATOR_WORKSPACE_LIMITS.wallTimeMs / 1000)}:${Math.ceil(CREATOR_WORKSPACE_LIMITS.wallTimeMs / 1000)}`],
];

export function buildPrlimitArgv(pid: number): string[] {
  return ["--pid", String(pid), ...CREATOR_PROCESS_LIMITS.flatMap(([name, value]) => [`${name}=${value}`])];
}

const defaultPrlimitRunner = (prlimitPath: string): PrlimitRunner => (pid) => {
  execFileSync(prlimitPath, buildPrlimitArgv(pid), { stdio: "ignore" });
};

function defaultTasksetRunner(tasksetPath: string): (pid: number, cpuCores: number) => void {
  return (pid, cpuCores) => {
    const available = Math.max(1, Math.min(cpuCores, availableParallelism()));
    execFileSync(tasksetPath, ["--pid", "--cpu-list", available === 1 ? "0" : `0-${available - 1}`, String(pid)], { stdio: "ignore" });
  };
}

function defaultResourceLimiter(
  runPrlimit: PrlimitRunner,
  runTaskset: (pid: number, cpuCores: number) => void,
): CreatorResourceLimitApplier {
  return (pid) => {
    runPrlimit(pid);
    runTaskset(pid, CREATOR_WORKSPACE_LIMITS.cpuCores);
  };
}

function directoryUsageBytes(root: string): number {
  let total = 0;
  const visit = (path: string): void => {
    for (const entry of readdirSync(path)) {
      const child = join(path, entry);
      const stats = lstatSync(child);
      if (stats.isDirectory()) visit(child);
      else total += stats.size;
    }
  };
  visit(root);
  return total;
}

const defaultOperationUsageReader: CreatorOperationUsageReader = async (operationPath, pid) => ({
  storageBytes: directoryUsageBytes(operationPath),
  processCount: descendantPids(pid).length + 1,
});

const defaultPrepareOperationWorkspace = (operationPath: string): void => {
  mkdirSync(join(operationPath, ".creator-tmp"), { recursive: true, mode: 0o700 });
};

export function validateShellCommand(command: string): void {
  const parsed = execShellInputSchema.safeParse({ command });
  if (!parsed.success) {
    throw new CreatorWorkspaceError(
      "CREATOR_WORKSPACE_POLICY_DENIED",
      parsed.error.issues[0]?.message ?? "Command tidak valid.",
    );
  }
}

function buildBwrapArgv(input: {
  bwrapPath: string;
  runtimeRoot: string;
  toolkitRoot: string;
  operationPath: string;
  seccompChildFd: number;
  command: string;
}): string[] {
  return [
    input.bwrapPath,
    "--die-with-parent",
    "--new-session",
    "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net",
    "--as-pid-1",
    "--cap-drop", "ALL",
    "--ro-bind", input.runtimeRoot, "/",
    "--ro-bind", input.toolkitRoot, "/opt/skill-creator-toolkit",
    "--bind", input.operationPath, "/workspace",
    "--bind", join(input.operationPath, ".creator-tmp"), "/tmp",
    "--proc", "/proc",
    "--dev", "/dev",
    "--clearenv",
    "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
    "--setenv", "HOME", "/tmp",
    "--setenv", "LC_ALL", "C.UTF-8",
    "--setenv", "CI", "1",
    "--chdir", "/workspace",
    "--seccomp", String(input.seccompChildFd),
    "--", "/usr/bin/bash", "--noprofile", "--norc", "-c", input.command,
  ];
}

const SIGNAL_BY_NUMBER = new Map<number, string>(
  Object.entries(osConstants.signals).map(([name, value]) => [value as number, name]),
);

const RESOURCE_SIGNAL_LIMITS: Readonly<Record<string, Exclude<CreatorShellExecutionResult["resourceLimit"], "none">>> = {
  SIGXCPU: "cpu",
  SIGXFSZ: "file",
  SIGSEGV: "memory",
  SIGBUS: "memory",
  SIGABRT: "memory",
  SIGKILL: "memory",
};

const FORK_UNAVAILABLE_PATTERN = /resource temporarily unavailable/i;

export class CreatorShellResourceLimitError extends CreatorWorkspaceError {
  constructor(
    readonly resourceLimit: Exclude<CreatorShellExecutionResult["resourceLimit"], "none">,
    message = "Command terkena limit sumber daya.",
  ) {
    super("CREATOR_SHELL_RESOURCE_LIMIT", message);
    this.name = "CreatorShellResourceLimitError";
  }
}

function classifyResourceLimit(
  exitCode: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): Exclude<CreatorShellExecutionResult["resourceLimit"], "none"> | null {
  let signalName: NodeJS.Signals | string | null = signal ?? null;
  if (signalName === null && exitCode !== null && exitCode > 128) {
    signalName = SIGNAL_BY_NUMBER.get(exitCode - 128) ?? null;
  }
  if (signalName !== null) {
    const kind = RESOURCE_SIGNAL_LIMITS[signalName];
    if (kind !== undefined) return kind;
  }
  if (exitCode !== null && exitCode !== 0 && FORK_UNAVAILABLE_PATTERN.test(stderr)) {
    return "process";
  }
  return null;
}

function decodeStream(chunks: readonly Uint8Array[]): string {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let text = "";
  for (let index = 0; index < chunks.length; index += 1) {
    text += decoder.decode(chunks[index]!, { stream: index < chunks.length - 1 });
  }
  text += decoder.decode();
  return sanitizeCreatorValue(text) as string;
}

function waitForShell(
  child: ChildProcess,
  signal: AbortSignal,
  deps: {
    clock: CreatorExecutorClock;
    killProcessGroup: CreatorKillProcessGroup;
    killProcessTreeAndWait: CreatorKillProcessTreeAndWait;
    operationPath: string;
    readOperationUsage: CreatorOperationUsageReader;
  },
): Promise<CreatorShellExecutionResult> {
  return new Promise((resolve, reject) => {
    const stdoutChunks: Uint8Array[] = [];
    const stderrChunks: Uint8Array[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let settled = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let exitSeen = false;
    let stdoutEndSeen = false;
    let stderrEndSeen = false;
    let timerHandle: unknown = null;
    let usageHandle: unknown = null;

    const killGroup = (): void => {
      const pid = child.pid;
      if (pid === undefined) return;
      try {
        deps.killProcessGroup(pid, "SIGKILL");
      } catch {
        return;
      }
    };

    const cleanupTree = async (): Promise<void> => {
      const pid = child.pid;
      if (pid === undefined) return;
      try { deps.killProcessGroup(pid, "SIGKILL"); } catch { /* process may have exited */ }
      await deps.killProcessTreeAndWait(pid);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (timerHandle !== null) deps.clock.clearTimeout(timerHandle);
      if (usageHandle !== null) deps.clock.clearTimeout(usageHandle);
      signal.removeEventListener("abort", onAbort);
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      void cleanupTree().finally(() => reject(error));
    };

    const maybeSettle = (): void => {
      if (settled) return;
      if (!exitSeen || !stdoutEndSeen || !stderrEndSeen) return;
      if (stdoutTruncated || stderrTruncated) {
        fail(new CreatorWorkspaceError("CREATOR_SHELL_OUTPUT_LIMIT", "Output melebihi batas."));
        return;
      }
      const stderr = decodeStream(stderrChunks);
      const resourceKind = classifyResourceLimit(exitCode, exitSignal, stderr);
      if (resourceKind !== null) {
        fail(new CreatorShellResourceLimitError(resourceKind));
        return;
      }
      settled = true;
      if (timerHandle !== null) deps.clock.clearTimeout(timerHandle);
      if (usageHandle !== null) deps.clock.clearTimeout(usageHandle);
      signal.removeEventListener("abort", onAbort);
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      void cleanupTree().then(() => resolve({
          exitCode,
          stdout: decodeStream(stdoutChunks),
          stderr,
          stdoutTruncated,
          stderrTruncated,
          timedOut: false,
          resourceLimit: "none",
        }), (error) => reject(error));
    };

    const onAbort = (): void => {
      if (settled) return;
      killGroup();
      fail(new CreatorWorkspaceError("CREATOR_SHELL_TIMEOUT", "Operasi shell dibatalkan."));
    };

    const onStdout = (chunk: Uint8Array): void => {
      if (settled) return;
      if (stdoutBytes + chunk.byteLength > CREATOR_WORKSPACE_LIMITS.stdoutBytes) {
        stdoutTruncated = true;
        killGroup();
        fail(new CreatorWorkspaceError("CREATOR_SHELL_OUTPUT_LIMIT", "Output stdout melebihi batas."));
        return;
      }
      stdoutBytes += chunk.byteLength;
      stdoutChunks.push(chunk);
    };

    const onStderr = (chunk: Uint8Array): void => {
      if (settled) return;
      if (stderrBytes + chunk.byteLength > CREATOR_WORKSPACE_LIMITS.stderrBytes) {
        stderrTruncated = true;
        killGroup();
        fail(new CreatorWorkspaceError("CREATOR_SHELL_OUTPUT_LIMIT", "Output stderr melebihi batas."));
        return;
      }
      stderrBytes += chunk.byteLength;
      stderrChunks.push(chunk);
    };

    const onStdoutEnd = (): void => {
      stdoutEndSeen = true;
      maybeSettle();
    };

    const onStderrEnd = (): void => {
      stderrEndSeen = true;
      maybeSettle();
    };

    const onExit = (code: number | null, sig: NodeJS.Signals | null): void => {
      exitCode = code;
      exitSignal = sig;
      exitSeen = true;
      maybeSettle();
    };

    const onError = (): void => {
      if (settled) return;
      settled = true;
      if (timerHandle !== null) deps.clock.clearTimeout(timerHandle);
      if (usageHandle !== null) deps.clock.clearTimeout(usageHandle);
      signal.removeEventListener("abort", onAbort);
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      reject(new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Runtime shell tidak tersedia."));
    };

    const onStreamError = (): void => {
      if (settled) return;
      killGroup();
      fail(new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Aliran output shell gagal."));
    };

    timerHandle = deps.clock.setTimeout(() => {
      killGroup();
      fail(new CreatorWorkspaceError("CREATOR_SHELL_TIMEOUT", "Waktu shell habis."));
    }, CREATOR_WORKSPACE_LIMITS.wallTimeMs);

    const checkUsage = async (): Promise<void> => {
      if (settled || child.pid === undefined) return;
      try {
        const usage = await deps.readOperationUsage(deps.operationPath, child.pid);
        if (usage.storageBytes > CREATOR_WORKSPACE_LIMITS.maxOperationBytes) {
          fail(new CreatorShellResourceLimitError("file", "Workspace operasi melebihi batas penyimpanan."));
          return;
        }
        if (usage.processCount > CREATOR_WORKSPACE_LIMITS.processCount) {
          fail(new CreatorShellResourceLimitError("process", "Jumlah proses melebihi batas."));
          return;
        }
      } catch {
        fail(new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Batas resource tidak dapat diverifikasi."));
        return;
      }
      if (!settled) usageHandle = deps.clock.setTimeout(() => { void checkUsage(); }, 100);
    };
    usageHandle = deps.clock.setTimeout(() => { void checkUsage(); }, 100);

    signal.addEventListener("abort", onAbort);
    child.on("exit", onExit);
    child.on("error", onError);
    if (child.stdout !== null && child.stdout !== undefined) {
      child.stdout.on("data", onStdout);
      child.stdout.on("end", onStdoutEnd);
      child.stdout.on("error", onStreamError);
    } else {
      stdoutEndSeen = true;
    }
    if (child.stderr !== null && child.stderr !== undefined) {
      child.stderr.on("data", onStderr);
      child.stderr.on("end", onStderrEnd);
      child.stderr.on("error", onStreamError);
    } else {
      stderrEndSeen = true;
    }
  });
}

export function createCreatorShellExecutor(options: CreatorShellExecutorOptions = {}): CreatorShellExecutor {
  const {
    spawn: spawnFn = defaultSpawn,
    killProcessGroup = defaultKillProcessGroup,
    killProcessTreeAndWait,
    clock = defaultClock,
    verifyLaunch = defaultVerifyLaunch,
    applyResourceLimits: configuredApplier,
    prlimitRunner,
    tasksetRunner,
    operationUsageReader = defaultOperationUsageReader,
    prepareOperationWorkspace = defaultPrepareOperationWorkspace,
    bwrapPath = CREATOR_SHELL_DEFAULTS.bwrapPath,
    prlimitPath = "/usr/bin/prlimit",
    tasksetPath = "/usr/bin/taskset",
    runtimeRoot = CREATOR_SHELL_DEFAULTS.runtimeRoot,
    toolkitRoot = CREATOR_SHELL_DEFAULTS.toolkitRoot,
    seccompPath = CREATOR_SHELL_DEFAULTS.seccompPath,
  } = options;

  const applyResourceLimits = configuredApplier ?? defaultResourceLimiter(
    prlimitRunner ?? defaultPrlimitRunner(prlimitPath),
    tasksetRunner ?? defaultTasksetRunner(tasksetPath),
  );

  return {
    async run(input) {
      validateShellCommand(input.command);
      if (input.signal.aborted) {
        throw new CreatorWorkspaceError("CREATOR_SHELL_TIMEOUT", "Operasi shell dibatalkan.");
      }

      verifyLaunch({
        bwrapPath,
        prlimitPath,
        tasksetPath,
        runtimeRoot,
        toolkitRoot,
        seccompPath,
        operationPath: input.operationPath,
      });
      try {
        prepareOperationWorkspace(input.operationPath);
      } catch {
        throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Workspace operasi tidak tersedia.");
      }

      let seccompFd: number;
      try {
        seccompFd = openSync(seccompPath, "r");
      } catch {
        throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Runtime shell tidak tersedia.");
      }

      const seccompChildFd = 3;
      const argv = buildBwrapArgv({
        bwrapPath,
        runtimeRoot,
        toolkitRoot,
        operationPath: input.operationPath,
        seccompChildFd,
        command: input.command,
      });

      let child: ChildProcess;
      try {
        child = spawnFn(argv, {
          detached: true,
          stdio: ["ignore", "pipe", "pipe", seccompFd],
          env: {} as NodeJS.ProcessEnv,
        });
      } catch {
        closeSync(seccompFd);
        throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Runtime shell tidak tersedia.");
      }
      closeSync(seccompFd);

      if (child.pid !== undefined) {
        try {
          applyResourceLimits(child.pid);
        } catch {
          await (killProcessTreeAndWait ?? defaultKillProcessTreeAndWait)(child.pid).catch(() => undefined);
          throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Batas resource tidak dapat diterapkan.");
        }
      } else {
        throw new CreatorWorkspaceError("CREATOR_SHELL_UNAVAILABLE", "Runtime shell tidak memiliki PID.");
      }

      return waitForShell(child, input.signal, {
        clock,
        killProcessGroup,
        killProcessTreeAndWait: killProcessTreeAndWait ?? defaultKillProcessTreeAndWait,
        operationPath: input.operationPath,
        readOperationUsage: operationUsageReader,
      });
    },
  };
}
