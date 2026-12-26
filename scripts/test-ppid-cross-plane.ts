#!/usr/bin/env node

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const closedChildren = new WeakSet<ChildProcess>();
const apiDir = path.join(root, "systems", "ppid", "api");
const mcpDir = path.join(root, "systems", "ppid", "mcp-server");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Unable to resolve loopback port"));
        return;
      }
      const { port } = address;
      server.close(() => {
        resolve(port);
      });
    });
    server.on("error", reject);
  });
}

function repoBinary(name: string): string {
  return process.platform === "win32" ? `${name}.cmd` : name;
}

interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

function run(command: string, args: string[], options: RunOptions = {}): void {
  const optionsLocal = {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: "inherit" as const,
  };
  const isWindowsScript = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  const result = isWindowsScript
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", command, ...args], optionsLocal)
    : spawnSync(command, args, optionsLocal);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${String(result.status)}`);
  }
}

function docker(args: string[]) {
  return spawnSync("docker", args, { encoding: "utf8" });
}

async function waitFor(
  url: string,
  timeoutMs: number,
  expectedStatus: string,
  child?: ChildProcess,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  let lastError = "";
  let activeController: AbortController | null = null;
  const childErrors: Error[] = [];
  const childIssue = (): string | null => {
    const [childError] = childErrors;
    if (childError) return `process error: ${childError.message}`;
    if (!child) return null;
    if (child.exitCode !== null) return `process exited with code ${String(child.exitCode)}`;
    if (child.signalCode !== null) return `process terminated by signal ${child.signalCode}`;
    return null;
  };
  const onExit = () => {
    activeController?.abort();
  };
  const onError = (error: Error) => {
    childErrors.push(error);
    activeController?.abort();
  };
  child?.once("exit", onExit);
  child?.once("error", onError);
  try {
    while (performance.now() < deadline) {
      const issue = childIssue();
      if (issue) {
        throw new Error(
          `${url} did not become ready: ${issue}${lastError ? ` (last error: ${lastError})` : ""}`,
        );
      }
      const remaining = deadline - performance.now();
      const controller = new AbortController();
      activeController = controller;
      const timer = setTimeout(() => {
        controller.abort();
      }, remaining);
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (response.ok) {
          const payload: unknown = await response.json().catch(() => null);
          if (
            typeof payload === "object" &&
            payload !== null &&
            "status" in payload &&
            payload.status === expectedStatus
          ) {
            return;
          }
          lastError = `HTTP ${String(response.status)} with unexpected readiness marker`;
        } else {
          lastError = `HTTP ${String(response.status)}`;
        }
      } catch (error) {
        if (!childIssue()) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      } finally {
        clearTimeout(timer);
        activeController = null;
      }
      const left = deadline - performance.now();
      if (left <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(300, left)));
    }
  } finally {
    child?.off("exit", onExit);
    child?.off("error", onError);
  }
  const issue = childIssue();
  if (issue) {
    throw new Error(
      `${url} did not become ready: ${issue}${lastError ? ` (last error: ${lastError})` : ""}`,
    );
  }
  throw new Error(`${url} did not become ready: ${lastError}`);
}

async function stopChildren(children: readonly ChildProcess[], timeoutMs = 5_000): Promise<void> {
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          const alreadyExited = child.exitCode !== null || child.signalCode !== null;
          if (alreadyExited && (closedChildren.has(child) || child.pid === undefined)) {
            resolve();
            return;
          }
          let settled = false;
          const timer = setTimeout(() => {
            console.error(
              `cleanup: child process ${String(child.pid)} did not exit within ${String(timeoutMs)}ms`,
            );
            finish();
          }, timeoutMs);
          function finish() {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            child.off("close", finish);
            child.off("exit", finish);
            child.off("error", finish);
            resolve();
          }
          child.once("close", finish);
          child.once("exit", finish);
          child.once("error", finish);
          if (!alreadyExited) {
            try {
              child.kill();
            } catch (error) {
              console.error(
                `cleanup: failed to terminate child process ${String(child.pid)}: ${error instanceof Error ? error.message : String(error)}`,
              );
              finish();
            }
          }
        }),
    ),
  );
}

interface StartedProcess {
  child: ChildProcess;
  stderrText: string;
}

function startService(command: string, args: string[], options: RunOptions): StartedProcess {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const started: StartedProcess = { child, stderrText: "" };
  child.once("close", () => {
    closedChildren.add(child);
  });
  child.stderr.on("data", (chunk: Buffer | string) => {
    started.stderrText += chunk.toString();
  });
  return started;
}

interface StartReadyOptions {
  label: string;
  marker: string;
  timeoutMs: number;
  url: (port: number) => string;
  start: (port: number) => StartedProcess;
}

async function startReady(
  options: StartReadyOptions,
): Promise<{ service: StartedProcess; port: number }> {
  const maxAttempts = 4;
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    const service = options.start(port);
    children.push(service.child);
    try {
      await waitFor(options.url(port), options.timeoutMs, options.marker, service.child);
      return { service, port };
    } catch (error) {
      await stopChildren([service.child]);
      const message = error instanceof Error ? error.message : String(error);
      const portInUse = /EADDRINUSE|address already in use/i.test(
        `${message}\n${service.stderrText}`,
      );
      if (!portInUse || attempt >= maxAttempts) {
        throw new Error(
          `${message}${service.stderrText ? `\n${options.label} stderr:\n${service.stderrText}` : ""}`,
        );
      }
      console.warn(
        `${options.label}: port ${String(port)} sedang dipakai, mencoba ulang (${String(attempt)}/${String(maxAttempts)})`,
      );
    }
  }
}

async function waitForPostgres(container: string): Promise<void> {
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    const result = docker(["exec", container, "pg_isready", "-U", "ppid", "-d", "ppid"]);
    if (result.status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("PostgreSQL cross-plane test container did not become ready");
}

async function startPostgres(container: string): Promise<{ port: number; databaseUrl: string }> {
  const maxAttempts = 4;
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    const started = docker([
      "run",
      "--rm",
      "-d",
      "--name",
      container,
      "-e",
      "POSTGRES_USER=ppid",
      "-e",
      "POSTGRES_PASSWORD=ppid",
      "-e",
      "POSTGRES_DB=ppid",
      "-p",
      `127.0.0.1:${String(port)}:5432`,
      "postgres:17-alpine",
    ]);
    if (started.status !== 0) {
      const detail = `${started.stdout}\n${started.stderr}`.trim();
      const portConflict =
        /port is already allocated|address already in use|bind for .* failed/i.test(detail);
      if (portConflict && attempt < maxAttempts) {
        docker(["rm", "-f", container]);
        console.warn(
          `PostgreSQL: port ${String(port)} sedang dipakai, mencoba ulang (${String(attempt)}/${String(maxAttempts)})`,
        );
        continue;
      }
      throw new Error(`Unable to start PostgreSQL: ${detail}`);
    }
    try {
      await waitForPostgres(container);
      return {
        port,
        databaseUrl: `postgres://ppid:ppid@127.0.0.1:${String(port)}/ppid`,
      };
    } catch (error) {
      docker(["rm", "-f", container]);
      throw error;
    }
  }
}

const container = `ppid-cross-test-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
const uploadDir = mkdtempSync(path.join(os.tmpdir(), "ppid-cross-uploads-"));
const children: ChildProcess[] = [];

try {
  const { databaseUrl } = await startPostgres(container);
  const integrationToken = randomBytes(24).toString("hex");
  const mcpToken = randomBytes(24).toString("hex");
  const secretKey = randomBytes(24).toString("hex");
  const adminPassword = "cross-plane-admin-password";

  run(repoBinary("npm"), ["run", "build", "--workspace", "@gemastik/ppid-api"]);
  run(repoBinary("npm"), ["run", "build", "--workspace", "@gemastik/ppid-mcp-server"]);

  const sharedEnv = {
    DATABASE_URL: databaseUrl,
    SECRET_KEY: secretKey,
    ENVIRONMENT: "test",
    NODE_ENV: "test",
    COOKIE_SECURE: "false",
    COOKIE_SAMESITE: "strict",
    UPLOAD_DIR: uploadDir,
    PPID_INTEGRATION_TOKEN: integrationToken,
    PPID_INTEGRATION_RATE_PER_MINUTE: "1000",
    PPID_INTEGRATION_BURST: "1000",
    FIRST_ADMIN_USERNAME: "admin-cross-plane",
    FIRST_ADMIN_PASSWORD: adminPassword,
  };

  run("node", ["dist/database/run-migrations.js"], { cwd: apiDir, env: sharedEnv });
  run("node", ["dist/bootstrap/run-bootstrap.js"], { cwd: apiDir, env: sharedEnv });

  const { port: apiPort } = await startReady({
    label: "PPID API",
    marker: "ok",
    timeoutMs: 20_000,
    url: (port) => `http://127.0.0.1:${String(port)}/api/health`,
    start: (port) =>
      startService("node", ["dist/main.js"], {
        cwd: apiDir,
        env: {
          ...sharedEnv,
          API_PORT: String(port),
          CORS_ORIGINS: `http://localhost:${String(port)}`,
        },
      }),
  });

  const { port: mcpPort } = await startReady({
    label: "PPID MCP",
    marker: "ready",
    timeoutMs: 20_000,
    url: (port) => `http://127.0.0.1:${String(port)}/readyz`,
    start: (port) =>
      startService("node", ["dist/main.js"], {
        cwd: mcpDir,
        env: {
          PPID_MCP_PORT: String(port),
          PPID_MCP_ACCESS_TOKEN: mcpToken,
          PPID_MCP_REQUEST_TIMEOUT_MS: "30000",
          PPID_MCP_SHUTDOWN_GRACE_MS: "5000",
          PPID_MCP_RATE_LIMIT_PER_MINUTE: "1000",
          PPID_MCP_ALLOWED_ORIGINS: "",
          PPID_API_INTERNAL_URL: `http://127.0.0.1:${String(apiPort)}`,
          PPID_INTEGRATION_TOKEN: integrationToken,
          PPID_INTEGRATION_CONTRACT_PATH: path.join(
            root,
            "systems",
            "ppid",
            "contracts",
            "ppid-integration-v1.json",
          ),
        },
      }),
  });

  run(repoBinary("npx"), ["vitest", "run", "tests/integration/real-ppid-api.test.ts"], {
    cwd: mcpDir,
    env: {
      PPID_REAL_API_TEST: "1",
      PPID_REAL_MCP_URL: `http://127.0.0.1:${String(mcpPort)}/mcp`,
      PPID_REAL_MCP_ACCESS_TOKEN: mcpToken,
      PPID_REAL_DATABASE_URL: databaseUrl,
    },
  });
  process.stdout.write("PPID cross-plane MCP-to-database test passed.\n");
} finally {
  await stopChildren(children);
  docker(["rm", "-f", container]);
  rmSync(uploadDir, { recursive: true, force: true });
}
