import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { collectSuiteTests, validateVitestReportFile } from "./ci/test-inventory.ts";

const root = resolve(import.meta.dirname, "..");
const container = "quality-pg-" + randomUUID();
const password = randomBytes(24).toString("hex");
const token = randomBytes(24).toString("hex");
const integrationToken = randomBytes(24).toString("hex");
const api = resolve(root, "systems/platform/api");
const mcp = resolve(root, "systems/ppid/mcp-server");
const cliArgs = process.argv.slice(2);
let reportFile: string | null = null;
let tempReportDir: string | null = null;
for (let index = 0; index < cliArgs.length; index += 1) {
  const arg = cliArgs[index];
  if (arg === "--outputFile") {
    const value = cliArgs[index + 1];
    if (value) reportFile = value;
    index += 1;
  } else if (arg?.startsWith("--outputFile=")) {
    reportFile = arg.slice("--outputFile=".length);
  }
}
if (!reportFile) {
  tempReportDir = mkdtempSync(resolve(tmpdir(), "platform-db-report-"));
  reportFile = resolve(tempReportDir, "vitest-report.json");
} else {
  reportFile = resolve(api, reportFile);
}
const reporterArgs: string[] = [];
if (!cliArgs.some((arg) => arg === "--reporter" || arg.startsWith("--reporter="))) {
  reporterArgs.push("--reporter=json");
}
if (!cliArgs.some((arg) => arg === "--outputFile" || arg.startsWith("--outputFile="))) {
  reporterArgs.push(`--outputFile=${reportFile}`);
}

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}
function runNode(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): void {
  execFileSync(process.execPath, [resolve(root, script), ...args], {
    cwd,
    env,
    stdio: "inherit",
  });
}
async function waitFor(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if (await check()) return;
    } catch {
      await delay(250);
    }
    await delay(250);
  }
  throw new Error("Isolated service did not become ready");
}
async function port(): Promise<number> {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const address = socket.address();
  if (!address || typeof address === "string") {
    socket.close();
    throw new Error("Unable to resolve loopback port");
  }
  const value = address.port;
  await new Promise((resolve) => socket.close(resolve));
  return value;
}

let server: ReturnType<typeof spawn> | undefined;
let started = false;
try {
  docker([
    "run",
    "-d",
    "--rm",
    "--name",
    container,
    "-e",
    "POSTGRES_PASSWORD=" + password,
    "-p",
    "127.0.0.1::5432",
    "pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061",
  ]);
  started = true;
  await waitFor(() => docker(["exec", container, "pg_isready", "-U", "postgres"]) !== "");
  const dbPort = docker(["port", container, "5432/tcp"]).split(":").at(-1) ?? "";
  const database = "postgres://postgres:" + password + "@127.0.0.1:" + dbPort + "/postgres";
  const mcpPort = await port();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: database,
    DATABASE_URL_TEST: database,
    DATABASE_SSL: "false",
    NODE_ENV: "development",
    BOOTSTRAP_ADMIN_EMAIL: "qa@example.test",
    BOOTSTRAP_ADMIN_PASSWORD: randomBytes(24).toString("hex"),
    BOOTSTRAP_INSTITUTION_SLUG: "ppid",
    BOOTSTRAP_MCP_ENDPOINT: "",
    LIGHTRAG_ADAPTER_URL: "http://127.0.0.1:1",
    LIGHTRAG_SERVICE_TOKEN: randomBytes(32).toString("hex"),
    LIGHTRAG_SIGNING_SECRET: randomBytes(32).toString("base64"),
    LIGHTRAG_WORKSPACE_SECRET: randomBytes(32).toString("base64"),
    QA_MCP_ENDPOINT: "http://127.0.0.1:" + String(mcpPort) + "/mcp",
    QA_MCP_TOKEN: token,
    PPID_MCP_PORT: String(mcpPort),
    PPID_MCP_ACCESS_TOKEN: token,
    PPID_MCP_ACCESS_TOKEN_NEXT: "",
    PPID_API_INTERNAL_URL: "http://127.0.0.1:1",
    PPID_INTEGRATION_TOKEN: integrationToken,
    PPID_MCP_ALLOWED_ORIGINS: "",
    PPID_INTEGRATION_CONTRACT_PATH: resolve(
      root,
      "systems/ppid/contracts/ppid-integration-v1.json",
    ),
  };
  const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));
  runNode(tsx, ["src/database/run-migrations.ts"], api, env);
  runNode(tsx, ["src/bootstrap/run-bootstrap.ts"], api, env);
  runNode("node_modules/typescript/bin/tsc", ["-p", "tsconfig.build.json"], mcp, env);
  server = spawn(process.execPath, [resolve(mcp, "dist/main.js")], {
    cwd: mcp,
    env,
    stdio: "inherit",
  });
  await waitFor(
    async () =>
      (
        await fetch("http://127.0.0.1:" + String(mcpPort) + "/healthz", {
          signal: AbortSignal.timeout(1000),
        })
      ).ok,
  );
  runNode(tsx, ["test/seed-integration-catalog.ts"], api, env);
  runNode(
    "node_modules/vitest/vitest.mjs",
    [
      "run",
      "--config",
      "vitest.integration.config.ts",
      "--maxWorkers=1",
      ...reporterArgs,
      ...cliArgs,
      "test/integration",
    ],
    api,
    {
      ...env,
      NODE_ENV: "test",
    },
  );
  const expected = collectSuiteTests(root, "systems/platform/api", "test:integration", "WORKTREE");
  const validation = validateVitestReportFile(reportFile, expected, root);
  if (!validation.ok) {
    for (const violation of validation.violations) console.error(violation);
    throw new Error("Validasi laporan Vitest integrasi Platform gagal");
  }
} finally {
  server?.kill();
  if (started) docker(["stop", container]);
  if (tempReportDir) rmSync(tempReportDir, { recursive: true, force: true });
}
