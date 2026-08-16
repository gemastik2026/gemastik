import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCreatorShellExecutor } from "@/lib/skill-creator/shell-executor";
import type { CreatorShellExecutor } from "@/lib/skill-creator/workspace-contracts";

const runtimePaths = {
  bwrapPath: process.env.CREATOR_BWRAP_PATH ?? "/usr/bin/bwrap",
  runtimeRoot: process.env.CREATOR_RUNTIME_ROOT ?? "/opt/creator-runtime",
  toolkitRoot: process.env.CREATOR_TOOLKIT_ROOT ?? "/opt/skill-creator-toolkit",
  seccompPath: process.env.CREATOR_SECCOMP_PATH ?? "/opt/creator-shell-seccomp.bpf",
};

const FIXED_ENV_KEYS = new Set(["PATH", "HOME", "LC_ALL", "CI"]);
const BASH_EXPORTED_KEYS = new Set(["PWD", "SHLVL", "_"]);

function probeRuntime(): { usable: boolean; reason: string } {
  for (const [label, path] of Object.entries(runtimePaths)) {
    if (!existsSync(path)) {
      return { usable: false, reason: `${label} missing at ${path}` };
    }
  }
  const opDir = mkdtempSync(join(tmpdir(), "creator-shell-probe-"));
  try {
    const argv = [
      runtimePaths.bwrapPath,
      "--die-with-parent",
      "--new-session",
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net",
      "--cap-drop", "ALL",
      "--ro-bind", runtimePaths.runtimeRoot, "/",
      "--bind", opDir, "/workspace",
      "--tmpfs", "/tmp",
      "--proc", "/proc",
      "--dev", "/dev",
      "--clearenv",
      "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
      "--setenv", "HOME", "/tmp",
      "--setenv", "LC_ALL", "C.UTF-8",
      "--setenv", "CI", "1",
      "--chdir", "/workspace",
      "--", "/usr/bin/bash", "--noprofile", "--norc", "-c", "printf probe",
    ];
    const result = spawnSync(argv[0]!, argv.slice(1), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
    if (result.error !== undefined) return { usable: false, reason: result.error.message };
    if (result.status !== 0) return { usable: false, reason: `bwrap exited ${result.status}: ${result.stderr?.trim()}` };
    if (result.stdout !== "probe") return { usable: false, reason: "probe output mismatch" };
    return { usable: true, reason: "ok" };
  } finally {
    rmSync(opDir, { recursive: true, force: true });
  }
}

const runtime = probeRuntime();
const smoke = runtime.usable ? describe : describe.skip;

describe("Creator shell runtime fail-closed contract", () => {
  it.skipIf(runtime.usable)("fails closed when the runtime is not usable", async () => {
    const opDir = await mkdtemp(join(tmpdir(), "creator-shell-failclosed-"));
    try {
      const executor = createCreatorShellExecutor({
        bwrapPath: runtimePaths.bwrapPath,
        runtimeRoot: runtimePaths.runtimeRoot,
        seccompPath: runtimePaths.seccompPath,
      });
      const outcome = await executor.run({
        operationPath: opDir,
        command: "printf ok",
        signal: new AbortController().signal,
      }).then((result) => ({ rejected: false as const, result }), (error: unknown) => ({ rejected: true as const, error }));
      if (outcome.rejected) {
        expect(outcome.error).toMatchObject({ code: "CREATOR_SHELL_UNAVAILABLE" });
        return;
      }
      expect(outcome.result.exitCode).not.toBe(0);
      expect(outcome.result.stdout).not.toContain("ok");
    } finally {
      await rm(opDir, { recursive: true, force: true });
    }
  });
});

smoke(`real Creator shell isolation (${runtime.reason})`, () => {
  const executor: CreatorShellExecutor = createCreatorShellExecutor({
    bwrapPath: runtimePaths.bwrapPath,
    runtimeRoot: runtimePaths.runtimeRoot,
    seccompPath: runtimePaths.seccompPath,
  });
  let opDir = "";

  const run = (command: string) => executor.run({ operationPath: opDir, command, signal: new AbortController().signal });

  beforeAll(async () => {
    opDir = await mkdtemp(join(tmpdir(), "creator-shell-isolation-"));
    await mkdir(join(opDir, "nested"), { recursive: true });
    await writeFile(join(opDir, "SKILL.md"), "# Smoke skill\ncontent-marker\n");
  });

  afterAll(async () => {
    await rm(opDir, { recursive: true, force: true });
  });

  it("lets Bash read and write the operation workspace across runs", async () => {
    const first = await run("printf 'created-by-bash' > marker.txt && cat marker.txt");
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain("created-by-bash");

    const second = await run("cat marker.txt");
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("created-by-bash");
  });

  it("executes Node.js and Python 3 from the runtime root", async () => {
    const node = await run("node -e 'console.log(6 * 7)'");
    expect(node.exitCode).toBe(0);
    expect(node.stdout.trim()).toBe("42");

    const python = await run("python3 -c 'print(6 * 7)'");
    expect(python.exitCode).toBe(0);
    expect(python.stdout.trim()).toBe("42");
  });

  it("exposes only the fixed environment allowlist", async () => {
    const result = await run("env");
    expect(result.exitCode).toBe(0);
    const lines = result.stdout.split("\n").filter((line) => line.length > 0);
    expect(lines.length).toBe(FIXED_ENV_KEYS.size + BASH_EXPORTED_KEYS.size);
    for (const line of lines) {
      const [key] = line.split("=", 1) as [string];
      expect(FIXED_ENV_KEYS.has(key) || BASH_EXPORTED_KEYS.has(key)).toBe(true);
    }
    expect(result.stdout).toContain("LC_ALL=C.UTF-8");
    expect(result.stdout).toContain("PATH=/usr/local/bin:/usr/bin:/bin");
    expect(result.stdout).not.toContain("SUPABASE_SECRET_KEY");
  });

  it("keeps the application source and parent container data out of the sandbox", async () => {
    const app = await run("ls /usr/src/app");
    expect(app.exitCode).not.toBe(0);

    const root = await run("ls /");
    expect(root.stdout).toContain("workspace");
    expect(root.stdout).toContain("proc");
    expect(root.stdout).toContain("dev");
    expect(root.stdout).not.toContain("usr/src/app");

    const runtimeOpt = await run("ls /opt");
    expect(runtimeOpt.exitCode).toBe(0);
    expect(runtimeOpt.stdout).toContain("skill-creator-toolkit");
    expect(runtimeOpt.stdout).not.toContain("creator-runtime");
  });

  it("blocks DNS, TCP, UDP, and Unix-socket access from the sandbox", async () => {
    const dns = await run("getent hosts example.com");
    expect(dns.exitCode).not.toBe(0);

    const tcp = await run("python3 -c 'import socket; s=socket.socket(); s.settimeout(3); s.connect((\"127.0.0.1\", 80))'");
    expect(tcp.exitCode).not.toBe(0);

    const udp = await run("python3 -c 'import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3); s.sendto(b\"x\", (\"8.8.8.8\", 53))'");
    expect(udp.exitCode).not.toBe(0);

    const unixSocket = await run("python3 -c 'import socket; s=socket.socket(socket.AF_UNIX); s.settimeout(3); s.connect(\"/var/run/docker.sock\")'");
    expect(unixSocket.exitCode).not.toBe(0);
  });

  it("enforces the compiled seccomp filter rather than letting it pass through", async () => {
    const mknod = await run("python3 -c 'import os; os.mknod(\"/tmp/probe\")'");
    expect(mknod.exitCode).not.toBe(0);
    expect(mknod.stderr).not.toContain("Traceback");

    const created = await run("ls /tmp/probe");
    expect(created.exitCode).not.toBe(0);
  });

  it("exposes SKILL.md only through /workspace", async () => {
    const viaWorkspace = await run("cat /workspace/SKILL.md");
    expect(viaWorkspace.exitCode).toBe(0);
    expect(viaWorkspace.stdout).toContain("content-marker");

    const atRoot = await run("cat /SKILL.md");
    expect(atRoot.exitCode).not.toBe(0);
  });

  it("does not leak the host filesystem or inherited sockets", async () => {
    const hostEtc = await run("ls /etc/passwd");
    expect(hostEtc.exitCode).not.toBe(0);

    const dockerSock = await run("ls /var/run/docker.sock");
    expect(dockerSock.exitCode).not.toBe(0);
  });

  it("denies setsid daemonization before a forked process can persist", async () => {
    const result = await run("python3 -c 'import os; child=os.fork(); child and os._exit(0); os.setsid(); open(\"daemon-alive\",\"w\").close()'");
    expect(result.exitCode).not.toBe(0);
    const file = await run("test ! -e daemon-alive");
    expect(file.exitCode).toBe(0);
  });
});
