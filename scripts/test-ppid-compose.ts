#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ppid-compose-test-"));
const project = `ppid-compose-test-${String(Date.now())}`;
const envFile = path.join(tempDir, "environment.env");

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

interface RunOptions {
  env?: Record<string, string | undefined>;
}

function run(command: string, args: string[], options: RunOptions = {}): string {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.status !== 0) {
    process.stderr.write(result.stdout);
    process.stderr.write(result.stderr);
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
  return result.stdout.trim();
}

function compose(...args: string[]): string {
  return run("docker", [
    "compose",
    "-p",
    project,
    "-f",
    "systems/ppid/compose.yml",
    "--env-file",
    envFile,
    ...args,
  ]);
}

function exec(service: string, ...args: string[]): string {
  return run("docker", ["exec", `${project}-${service}-1`, ...args]);
}

async function main(): Promise<void> {
  const webPort = await freePort();
  const databasePort = await freePort();
  const mcpPort = await freePort();
  const adminPassword = "compose-smoke-admin-password";
  const secret = randomBytes(24).toString("hex");
  const integrationToken = randomBytes(24).toString("hex");
  const mcpToken = randomBytes(24).toString("hex");

  fs.writeFileSync(
    envFile,
    [
      "PPID_POSTGRES_USER=ppid",
      "PPID_POSTGRES_PASSWORD=ppid-compose-smoke-db-password",
      "PPID_POSTGRES_DB=ppid",
      "DATABASE_POOL_MAX=5",
      `SECRET_KEY=${secret}`,
      "ACCESS_TOKEN_EXPIRE_MINUTES=30",
      `CORS_ORIGINS=http://localhost:${String(webPort)}`,
      "COOKIE_DOMAIN=",
      "FIRST_ADMIN_USERNAME=admin-ppid",
      `FIRST_ADMIN_PASSWORD=${adminPassword}`,
      `PPID_INTEGRATION_TOKEN=${integrationToken}`,
      "PPID_INTEGRATION_RATE_PER_MINUTE=600",
      "PPID_INTEGRATION_BURST=100",
      `PPID_WEB_PORT=${String(webPort)}`,
      `PPID_DB_PORT=${String(databasePort)}`,
      `PPID_MCP_PORT=${String(mcpPort)}`,
      `PPID_MCP_ACCESS_TOKEN=${mcpToken}`,
      "PPID_MCP_ACCESS_TOKEN_NEXT=",
      "PPID_MCP_REQUEST_TIMEOUT_MS=30000",
      "PPID_MCP_SHUTDOWN_GRACE_MS=10000",
      "PPID_MCP_RATE_LIMIT_PER_MINUTE=600",
      "PPID_MCP_ALLOWED_ORIGINS=",
      "ENVIRONMENT=development",
      "NODE_ENV=development",
      "COOKIE_SECURE=false",
      "COOKIE_SAMESITE=lax",
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o600 },
  );

  try {
    compose("up", "-d", "--build", "--wait", "ppid-db", "ppid-api", "ppid-mcp-server", "ppid-web");

    const health = exec(
      "ppid-api",
      "node",
      "-e",
      "fetch('http://127.0.0.1:8000/api/health').then(async r=>console.log(r.status,await r.text()))",
    );
    if (!health.includes("200")) throw new Error(`Unexpected API health: ${health}`);

    const login = exec(
      "ppid-api",
      "node",
      "-e",
      `fetch('http://127.0.0.1:8000/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','Origin':'http://localhost:${String(webPort)}'},body:JSON.stringify({username:'admin-ppid',password:'${adminPassword}'})}).then(async r=>console.log(r.status,await r.text()))`,
    );
    if (!login.includes("200")) throw new Error(`First admin login failed: ${login}`);

    const ready = exec(
      "ppid-mcp-server",
      "node",
      "-e",
      "fetch('http://127.0.0.1:8001/readyz').then(async r=>console.log(r.status,await r.text()))",
    );
    if (!ready.includes("200")) throw new Error(`MCP readiness failed: ${ready}`);

    const web = await fetch(`http://127.0.0.1:${String(webPort)}/healthz`);
    if (!web.ok) throw new Error(`Portal health failed: HTTP ${String(web.status)}`);
    const webBody = await web.text();
    if (!webBody.includes("ok")) throw new Error(`Portal health body unexpected: ${webBody}`);

    const migrations = exec("ppid-api", "node", "systems/ppid/api/dist/database/run-migrations.js");
    if (!migrations.includes("No pending PPID migrations")) {
      throw new Error(`Migrations were not idempotent: ${migrations}`);
    }
    const bootstrap = exec("ppid-api", "node", "systems/ppid/api/dist/bootstrap/run-bootstrap.js");
    if (!bootstrap.includes("existing administrator preserved")) {
      throw new Error(`Bootstrap was not idempotent: ${bootstrap}`);
    }
    const users = run("docker", [
      "exec",
      `${project}-ppid-db-1`,
      "psql",
      "-U",
      "ppid",
      "-d",
      "ppid",
      "-tAc",
      "select count(*) from ppid.users",
    ]);
    if (users !== "1") throw new Error(`Expected one preserved administrator, found ${users}`);

    process.stdout.write("PPID isolated Compose stack smoke test passed.\n");
  } finally {
    compose("down", "-v");
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
