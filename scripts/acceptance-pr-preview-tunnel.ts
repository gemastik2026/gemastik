import { spawn } from "node:child_process";
import { connect } from "node:net";
import process from "node:process";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function portReady(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => {
      done(true);
    });
    socket.once("error", () => {
      done(false);
    });
    socket.setTimeout(1000, () => {
      done(false);
    });
  });
}

async function main(): Promise<void> {
  const sshHost = process.env["GEMASTIK_PREVIEW_SSH_HOST"] ?? "ai-server";
  const remoteSocket =
    process.env["GEMASTIK_PREVIEW_REMOTE_SOCKET"] ?? "/run/user/1004/gemastik/web.sock";
  const port = 13443;
  const tunnel = spawn(
    "ssh",
    [
      "-NT",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=30",
      "-o",
      "ServerAliveCountMax=3",
      "-L",
      `127.0.0.1:${String(port)}:${remoteSocket}`,
      sshHost,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const stop = (): void => {
    if (!tunnel.killed) tunnel.kill("SIGTERM");
  };
  process.on("exit", stop);
  process.on("SIGINT", () => {
    stop();
    process.exitCode = 130;
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (tunnel.exitCode !== null) throw new Error("Tunnel SSH berhenti sebelum loopback siap");
      if (await portReady(port)) {
        ready = true;
        break;
      }
      await delay(200);
    }
    if (!ready) throw new Error(`Loopback tunnel SSH tidak siap pada port ${String(port)}`);
    const runner = spawn(
      process.execPath,
      ["scripts/acceptance-pr-preview-browser.ts", ...process.argv.slice(2)],
      {
        stdio: "inherit",
      },
    );
    const exitCode = await new Promise<number>((resolve) => {
      runner.once("exit", (code) => {
        resolve(code ?? 1);
      });
    });
    if (exitCode !== 0)
      throw new Error(`Acceptance browser preview gagal dengan kode ${String(exitCode)}`);
  } finally {
    stop();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `[acceptance-pr-preview-tunnel] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
