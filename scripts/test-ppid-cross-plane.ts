#!/usr/bin/env node

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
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

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${String(response.status)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${url} did not become ready: ${lastError}`);
}

async function waitForPostgres(container: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const result = docker(["exec", container, "pg_isready", "-U", "ppid", "-d", "ppid"]);
    if (result.status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("PostgreSQL cross-plane test container did not become ready");
}

const container = `ppid-cross-test-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
const uploadDir = mkdtempSync(path.join(os.tmpdir(), "ppid-cross-uploads-"));
const children: ChildProcess[] = [];

try {
  const databasePort = await freePort();
  const databaseUrl = `postgres://ppid:ppid@127.0.0.1:${String(databasePort)}/ppid`;
  const integrationToken = randomBytes(24).toString("hex");
  const mcpToken = randomBytes(24).toString("hex");
  const secretKey = randomBytes(24).toString("hex");
  const adminPassword = "cross-plane-admin-password";
  const apiPort = await freePort();
  const mcpPort = await freePort();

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
    `127.0.0.1:${String(databasePort)}:5432`,
    "postgres:17-alpine",
  ]);
  if (started.status !== 0) {
    throw new Error(`Unable to start PostgreSQL: ${started.stderr}`);
  }
  await waitForPostgres(container);

  run(repoBinary("npm"), ["run", "build", "--workspace", "@gemastik/ppid-api"]);
  run(repoBinary("npm"), ["run", "build", "--workspace", "@gemastik/ppid-mcp-server"]);

  const sharedEnv = {
    DATABASE_URL: databaseUrl,
    SECRET_KEY: secretKey,
    ENVIRONMENT: "test",
    NODE_ENV: "test",
    CORS_ORIGINS: `http://localhost:${String(apiPort)}`,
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

  const api = spawn("node", ["dist/main.js"], {
    cwd: apiDir,
    env: { ...process.env, ...sharedEnv, API_PORT: String(apiPort) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(api);
  let apiStderr = "";
  api.stderr.on("data", (chunk: Buffer | string) => {
    apiStderr += chunk.toString();
  });
  await waitFor(`http://127.0.0.1:${String(apiPort)}/api/health`, 20_000).catch(
    (error: unknown) => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nAPI stderr:\n${apiStderr}`,
      );
    },
  );

  const mcp = spawn("node", ["dist/main.js"], {
    cwd: mcpDir,
    env: {
      ...process.env,
      PPID_MCP_PORT: String(mcpPort),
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
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(mcp);
  let mcpStderr = "";
  mcp.stderr.on("data", (chunk: Buffer | string) => {
    mcpStderr += chunk.toString();
  });
  await waitFor(`http://127.0.0.1:${String(mcpPort)}/readyz`, 20_000).catch((error: unknown) => {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nMCP stderr:\n${mcpStderr}`,
    );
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
  for (const child of children) {
    child.kill();
  }
  docker(["rm", "-f", container]);
  rmSync(uploadDir, { recursive: true, force: true });
}
