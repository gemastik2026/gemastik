import { EventEmitter } from "node:events";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPrlimitArgv,
  createCreatorShellExecutor,
  validateShellCommand,
  type CreatorSpawn,
  type CreatorShellExecutorOptions,
} from "@/lib/skill-creator/shell-executor";
import {
  CREATOR_WORKSPACE_LIMITS,
  type CreatorShellExecutor,
} from "@/lib/skill-creator/workspace-contracts";

type StreamEmitter = EventEmitter & { destroy: ReturnType<typeof vi.fn> };

class FakeChild extends EventEmitter {
  pid: number;
  stdout: StreamEmitter;
  stderr: StreamEmitter;
  kill = vi.fn();

  constructor(pid: number) {
    super();
    this.pid = pid;
    this.stdout = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    this.stderr = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  }
}

let tempRoot: string;
let seccompPath: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "creator-shell-exec-"));
  seccompPath = join(tempRoot, "creator-shell-seccomp.bpf");
  await writeFile(seccompPath, Buffer.from("placeholder-bpf"));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

function completedChild(options: {
  pid?: number;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
} = {}): FakeChild {
  const { pid = 111, stdout = "", stderr = "", exitCode = 0, signal = null } = options;
  const child = new FakeChild(pid);
  queueMicrotask(() => {
    child.stdout.emit("data", Buffer.from(stdout));
    child.stdout.emit("end");
    child.stderr.emit("data", Buffer.from(stderr));
    child.stderr.emit("end");
    child.emit("exit", exitCode, signal);
  });
  return child;
}

function longRunningChild(pid = 222): FakeChild {
  return new FakeChild(pid);
}

function createTestExecutor(
  spawn: CreatorSpawn,
  overrides: Partial<CreatorShellExecutorOptions> = {},
): CreatorShellExecutor {
  return createCreatorShellExecutor({
    spawn,
    bwrapPath: "/usr/bin/bwrap",
    runtimeRoot: "/opt/creator-runtime",
    seccompPath,
    verifyLaunch: () => {},
    applyResourceLimits: () => {},
    killProcessGroup: vi.fn(),
    killProcessTreeAndWait: vi.fn(async () => undefined),
    prepareOperationWorkspace: () => {},
    clock: { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() },
    ...overrides,
  });
}

function runInput(command = "printf ok") {
  return {
    operationPath: "/tmp/operation",
    command,
    signal: new AbortController().signal,
  };
}

describe("Creator shell executor launcher invariants", () => {
  it("always launches the fixed Bash command in /workspace", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({ stdout: "ok\n" }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await executor.run(runInput("printf ok"));

    expect(spawn).toHaveBeenCalledTimes(1);
    const argv = spawn.mock.calls[0]![0] as string[];
    expect(argv[0]).toBe("/usr/bin/bwrap");
    expect(argv).toContain("--chdir");
    expect(argv).toContain("/workspace");
    expect(argv).toContain("/opt/skill-creator-toolkit");
    expect(argv.slice(-6, -1)).toEqual(["--", "/usr/bin/bash", "--noprofile", "--norc", "-c"]);
    expect(argv[argv.length - 1]).toBe("printf ok");
    expect(argv).not.toContain("--network");
  });

  it("cleans the inherited environment and keeps the network namespace off", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await executor.run(runInput("env"));

    const argv = spawn.mock.calls[0]![0] as string[];
    expect(argv).toContain("--unshare-net");
    expect(argv).toContain("--clearenv");
    expect(argv).not.toContain("--share-net");
    expect(argv).not.toContain("--network");

    const options = spawn.mock.calls[0]![1] as SpawnOptions;
    expect(options.env).toEqual({});
    expect(options.detached).toBe(true);
  });

  it("mounts the read-only runtime and operation workspace and passes the seccomp profile", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await executor.run(runInput("pwd"));

    const argv = spawn.mock.calls[0]![0] as string[];
    expect(argv).toContain("--die-with-parent");
    expect(argv).toContain("--new-session");
    expect(argv).toContain("--unshare-user");
    expect(argv).toContain("--unshare-pid");
    expect(argv).toContain("--unshare-ipc");
    expect(argv).toContain("--unshare-uts");
    expect(argv).toContain("--cap-drop");
    expect(argv).toContain("ALL");
    expect(argv).toContain("--ro-bind");
    expect(argv).toContain("/opt/creator-runtime");
    expect(argv).toContain("--bind");
    expect(argv).toContain("/tmp/operation");
    expect(argv).toContain("/workspace");
    expect(argv).toContain("--proc");
    expect(argv).toContain("--dev");
    expect(argv).toContain("--as-pid-1");
    expect(argv).toContain("--setenv");
    expect(argv).toContain("--seccomp");

    const options = spawn.mock.calls[0]![1] as SpawnOptions;
    expect(options.stdio).toHaveLength(4);
    expect(options.stdio?.[0]).toBe("ignore");
    expect(options.stdio?.[3]).toEqual(expect.any(Number));
  });

  it("applies the fixed resource ceilings to the launcher process", async () => {
    const child = completedChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const applyResourceLimits = vi.fn();
    const executor = createTestExecutor(spawn, { applyResourceLimits });
    await executor.run(runInput());

    expect(applyResourceLimits).toHaveBeenCalledWith(child.pid);
  });
});

describe("Creator shell executor completion and classification", () => {
  it("resolves with exit code, sanitized output, and clean resource flags on success", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({ stdout: "ok\n", stderr: "warn\n" }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    const result = await executor.run(runInput());

    expect(result).toEqual({
      exitCode: 0,
      stdout: "ok\n",
      stderr: "warn\n",
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false,
      resourceLimit: "none",
    });
  });

  it("resolves a nonzero exit as a normal completion", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({ exitCode: 3, stderr: "boom\n" }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    const result = await executor.run(runInput());

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toBe("boom\n");
    expect(result.resourceLimit).toBe("none");
    expect(result.timedOut).toBe(false);
  });

  it("sanitizes output secrets and replaces invalid UTF-8 with replacement characters", async () => {
    const child = new FakeChild(333);
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    const pending = executor.run(runInput("cat"));

    child.stdout.emit("data", Buffer.from([0xff, 0xfe]));
    child.stdout.emit("data", Buffer.from("password=hunter2\n"));
    child.stdout.emit("end");
    child.stderr.emit("end");
    child.emit("exit", 0, null);

    const result = await pending;
    expect(result.stdout).toBe("\uFFFD\uFFFD[REDACTED]\n");
  });

  it("kills the complete process group and rejects CREATOR_SHELL_TIMEOUT on abort", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => longRunningChild() as unknown as ChildProcess);
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { killProcessGroup: processKillGroup });
    const controller = new AbortController();
    const pending = executor.run({
      operationPath: "/tmp/operation",
      command: "sleep 999",
      signal: controller.signal,
    });

    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_TIMEOUT" });
    expect(processKillGroup).toHaveBeenCalledWith(expect.any(Number), "SIGKILL");
  });

  it("waits for the complete descendant tree before rejecting an aborted operation", async () => {
    const child = longRunningChild(444);
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const killProcessTreeAndWait = vi.fn(async () => undefined);
    const executor = createTestExecutor(spawn, { killProcessTreeAndWait });
    const controller = new AbortController();
    const pending = executor.run({ ...runInput("setsid sh -c 'sleep 999'"), signal: controller.signal });

    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_TIMEOUT" });
    expect(killProcessTreeAndWait).toHaveBeenCalledWith(child.pid);
  });

  it("rejects a pre-aborted signal without spawning", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    const controller = new AbortController();
    controller.abort();

    await expect(executor.run({ operationPath: "/tmp/operation", command: "echo hi", signal: controller.signal }))
      .rejects.toMatchObject({ code: "CREATOR_SHELL_TIMEOUT" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects CREATOR_SHELL_TIMEOUT when the wall clock expires and kills the group", async () => {
    let wallHandler: (() => void) | undefined;
    const clock = {
      setTimeout: vi.fn((handler: () => void, ms: number) => {
        if (ms === CREATOR_WORKSPACE_LIMITS.wallTimeMs) wallHandler = handler;
        return 42;
      }),
      clearTimeout: vi.fn(),
    };
    const child = longRunningChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { clock, killProcessGroup: processKillGroup });

    const pending = executor.run({
      operationPath: "/tmp/operation",
      command: "sleep 999",
      signal: new AbortController().signal,
    });
    expect(wallHandler).toBeDefined();
    expect(clock.setTimeout).toHaveBeenCalledWith(expect.any(Function), CREATOR_WORKSPACE_LIMITS.wallTimeMs);

    wallHandler!();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_TIMEOUT" });
    expect(processKillGroup).toHaveBeenCalledWith(child.pid, "SIGKILL");
    expect(clock.clearTimeout).toHaveBeenCalledWith(42);
  });

  it("rejects CREATOR_SHELL_OUTPUT_LIMIT when stdout exceeds 1 MiB and kills the group", async () => {
    const child = longRunningChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { killProcessGroup: processKillGroup });

    const pending = executor.run(runInput("yes"));
    child.stdout.emit("data", Buffer.alloc(CREATOR_WORKSPACE_LIMITS.stdoutBytes + 1));

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_OUTPUT_LIMIT" });
    expect(processKillGroup).toHaveBeenCalledWith(child.pid, "SIGKILL");
  });

  it("classifies SIGXCPU as a CPU resource limit", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({ exitCode: null, signal: "SIGXCPU" }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await expect(executor.run(runInput())).rejects.toMatchObject({
      code: "CREATOR_SHELL_RESOURCE_LIMIT",
      resourceLimit: "cpu",
    });
  });

  it("classifies a 128+signal exit as a file resource limit", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({ exitCode: 128 + 25, signal: null }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await expect(executor.run(runInput())).rejects.toMatchObject({
      code: "CREATOR_SHELL_RESOURCE_LIMIT",
      resourceLimit: "file",
    });
  });

  it("classifies fork resource exhaustion as a process resource limit", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild({
      exitCode: 1,
      stderr: "bash: fork: retry: Resource temporarily unavailable\n",
    }) as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await expect(executor.run(runInput())).rejects.toMatchObject({
      code: "CREATOR_SHELL_RESOURCE_LIMIT",
      resourceLimit: "process",
    });
  });

  it("fails closed when an output stream errors during the run", async () => {
    const child = longRunningChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { killProcessGroup: processKillGroup });

    const pending = executor.run(runInput());
    child.stdout.emit("error", Object.assign(new Error("connection reset"), { code: "ECONNRESET" }));

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(processKillGroup).toHaveBeenCalledWith(child.pid, "SIGKILL");
  });

  it("swallows output stream errors after the run has settled", async () => {
    const child = completedChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);
    await executor.run(runInput());

    expect(() => {
      child.stdout.emit("error", Object.assign(new Error("connection reset"), { code: "ECONNRESET" }));
      child.stderr.emit("error", Object.assign(new Error("input/output error"), { code: "EIO" }));
    }).not.toThrow();
  });

  it("skips process-group kill when the child has no pid", async () => {
    const child = longRunningChild();
    child.pid = undefined as unknown as number;
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { killProcessGroup: processKillGroup });
    const controller = new AbortController();
    const pending = executor.run({
      operationPath: "/tmp/operation",
      command: "sleep 999",
      signal: controller.signal,
    });

    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(processKillGroup).not.toHaveBeenCalled();
  });
});

describe("Creator shell executor resource ceilings", () => {
  it("builds the fixed prlimit argv with the configured ceilings", () => {
    expect(buildPrlimitArgv(123)).toEqual([
      "--pid", "123",
      "--as=1073741824:1073741824",
      "--nproc=128:128",
      "--fsize=536870912:536870912",
      "--nofile=256:256",
      "--cpu=300:300",
    ]);
  });

  it("runs the prlimit runner against the launcher pid", async () => {
    const child = completedChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const prlimitRunner = vi.fn();
    const executor = createCreatorShellExecutor({
      spawn,
      bwrapPath: "/usr/bin/bwrap",
      runtimeRoot: "/opt/creator-runtime",
      seccompPath,
      verifyLaunch: () => {},
      prlimitRunner,
      tasksetRunner: vi.fn(),
    });

    await executor.run(runInput());
    expect(prlimitRunner).toHaveBeenCalledWith(child.pid);
  });

  it("fails closed and cleans the process tree when applying fixed limits fails", async () => {
    const child = longRunningChild(555);
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess);
    const killProcessTreeAndWait = vi.fn(async () => undefined);
    const executor = createTestExecutor(spawn, {
      applyResourceLimits: () => { throw new Error("prlimit unavailable"); },
      killProcessTreeAndWait,
    });

    await expect(executor.run(runInput())).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(killProcessTreeAndWait).toHaveBeenCalledWith(child.pid);
  });

  it("kills an operation that exceeds the aggregate workspace and tmp storage ceiling", async () => {
    let usageHandler: (() => void) | undefined;
    const child = longRunningChild(556);
    const executor = createTestExecutor(
      vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess),
      {
        operationUsageReader: vi.fn(async () => ({ storageBytes: CREATOR_WORKSPACE_LIMITS.maxOperationBytes + 1, processCount: 1 })),
        clock: {
          setTimeout: vi.fn((handler: () => void, ms: number) => {
            if (ms === 100) usageHandler = handler;
            return 12;
          }),
          clearTimeout: vi.fn(),
        },
      },
    );
    const pending = executor.run(runInput("dd if=/dev/zero of=/tmp/fill"));
    usageHandler!();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_RESOURCE_LIMIT", resourceLimit: "file" });
  });

  it("kills an operation that exceeds the process ceiling even after setsid", async () => {
    let usageHandler: (() => void) | undefined;
    const child = longRunningChild(557);
    const executor = createTestExecutor(
      vi.fn<CreatorSpawn>((_argv, _options) => child as unknown as ChildProcess),
      {
        operationUsageReader: vi.fn(async () => ({ storageBytes: 0, processCount: CREATOR_WORKSPACE_LIMITS.processCount + 1 })),
        clock: {
          setTimeout: vi.fn((handler: () => void, ms: number) => {
            if (ms === 100) usageHandler = handler;
            return 13;
          }),
          clearTimeout: vi.fn(),
        },
      },
    );
    const pending = executor.run(runInput("setsid sh -c 'fork-bomb'"));
    usageHandler!();

    await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_RESOURCE_LIMIT", resourceLimit: "process" });
  });
});

describe("Creator shell executor fail-closed prerequisites", () => {
  it("fails closed with CREATOR_SHELL_UNAVAILABLE when Bubblewrap is missing", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createCreatorShellExecutor({
      spawn,
      bwrapPath: join(tempRoot, "missing-bwrap"),
      runtimeRoot: tempRoot,
      seccompPath,
    });

    await expect(executor.run(runInput())).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fails closed with CREATOR_SHELL_UNAVAILABLE when the seccomp profile is missing", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createCreatorShellExecutor({
      spawn,
      bwrapPath: "/bin/sh",
      runtimeRoot: tempRoot,
      seccompPath: join(tempRoot, "missing-seccomp.bpf"),
    });

    await expect(executor.run(runInput())).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fails closed with CREATOR_SHELL_UNAVAILABLE when spawning is denied", async () => {
    const child = longRunningChild();
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => {
      queueMicrotask(() => {
        child.emit("error", Object.assign(new Error("permission denied"), { code: "EPERM" }));
      });
      return child as unknown as ChildProcess;
    });
    const processKillGroup = vi.fn();
    const executor = createTestExecutor(spawn, { killProcessGroup: processKillGroup });

    await expect(executor.run(runInput())).rejects.toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
    expect(processKillGroup).not.toHaveBeenCalled();
  });
});

describe("Creator shell executor command contract", () => {
  it("rejects an invalid command before spawning", async () => {
    const spawn = vi.fn<CreatorSpawn>((_argv, _options) => completedChild() as unknown as ChildProcess);
    const executor = createTestExecutor(spawn);

    await expect(executor.run({ ...runInput(""), command: "" })).rejects.toMatchObject({
      code: "CREATOR_WORKSPACE_POLICY_DENIED",
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("accepts a short valid UTF-8 command", () => {
    expect(() => validateShellCommand("printf 'ok'")).not.toThrow();
    expect(() => validateShellCommand("echo 😀")).not.toThrow();
  });

  it.each([
    ["empty", ""],
    ["whitespace-only", "   \t "],
    ["NUL", "printf '\0'"],
    ["lone surrogate", "printf '\uD800'"],
    ["oversized", "x".repeat(CREATOR_WORKSPACE_LIMITS.commandBytes + 1)],
  ])("rejects %s commands", (_label, command) => {
    expect(() => validateShellCommand(command)).toThrow();
  });
});
