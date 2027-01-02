import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { collectSuiteTests, validateVitestReport } from "./ci/test-inventory.ts";
import { VITEST_REPORT_MARKER } from "./ci/vitest-console-reporter.ts";
import { stringifyJson } from "./lib/json.ts";
import {
  runVitestStreaming,
  sanitizeDiagnosticLine,
  wrapperVitestArgumentViolations,
} from "./ci/vitest-stream.ts";

const root = resolve(import.meta.dirname, "..");
const api = resolve(root, "systems/platform/api");
const mcp = resolve(root, "systems/ppid/mcp-server");
const reporterPath = fileURLToPath(new URL("./ci/vitest-console-reporter.ts", import.meta.url));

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

function removeNodeModulesLink(link: string): void {
  try {
    if (process.platform === "win32") rmdirSync(link);
    else unlinkSync(link);
  } catch (error) {
    process.stderr.write(`Peringatan cleanup tautan node_modules: ${String(error)}\n`);
  }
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

interface ParsedCliArgs {
  emitReport: boolean;
  args: string[];
  violations: string[];
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let emitReport = false;
  const args: string[] = [];
  for (const arg of argv) {
    if (arg === "--gemastik-vitest-stream-report") {
      emitReport = true;
      continue;
    }
    args.push(arg);
  }
  return { emitReport, args, violations: wrapperVitestArgumentViolations(args) };
}

async function main(): Promise<void> {
  const parsedArgs = parseCliArgs(process.argv.slice(2));
  if (parsedArgs.violations.length > 0) {
    for (const violation of parsedArgs.violations) console.error(violation);
    process.exitCode = 1;
    return;
  }
  const container = "quality-pg-" + randomUUID();
  const password = randomBytes(24).toString("hex");
  const token = randomBytes(24).toString("hex");
  const integrationToken = randomBytes(24).toString("hex");
  let server: ReturnType<typeof spawn> | undefined;
  let started = false;
  const mcpNodeModulesLinks: string[] = [];
  let mcpBuildRoot: string | null = null;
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
    delete env["NODE_V8_COVERAGE"];
    const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));
    runNode(tsx, ["src/database/run-migrations.ts"], api, env);
    runNode(tsx, ["src/bootstrap/run-bootstrap.ts"], api, env);
    mcpBuildRoot = mkdtempSync(join(tmpdir(), "platform-db-mcp-"));
    const stagedMcp = join(mcpBuildRoot, relative(root, mcp));
    const mcpOutDir = join(stagedMcp, "dist");
    mkdirSync(stagedMcp, { recursive: true });
    writeFileSync(join(stagedMcp, "package.json"), '{"type":"commonjs"}\n');
    for (const directory of [root, join(root, "systems"), join(root, "systems", "ppid"), mcp]) {
      const target = join(directory, "node_modules");
      if (!existsSync(target)) continue;
      const link = join(mcpBuildRoot, relative(root, directory), "node_modules");
      symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
      mcpNodeModulesLinks.push(link);
    }
    runNode(
      "node_modules/typescript/bin/tsc",
      ["-p", "tsconfig.build.json", "--outDir", mcpOutDir],
      mcp,
      env,
    );
    server = spawn(process.execPath, [join(mcpOutDir, "main.js")], {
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
    const vitestEnv: NodeJS.ProcessEnv = { ...env, NODE_ENV: "test" };
    delete vitestEnv["NODE_V8_COVERAGE"];
    const vitestResult = await runVitestStreaming({
      command: process.execPath,
      args: [
        resolve(root, "node_modules/vitest/vitest.mjs"),
        "run",
        "--config",
        "vitest.integration.config.ts",
        "--maxWorkers=1",
        "--reporter=default",
        `--reporter=${reporterPath}`,
        ...parsedArgs.args,
        "test/integration",
      ],
      cwd: api,
      env: vitestEnv,
    });
    const failures: string[] = [];
    if (vitestResult.spawnError) failures.push(`Proses gagal dimulai: ${vitestResult.spawnError}`);
    if (vitestResult.timedOut) failures.push("Proses Vitest melewati batas waktu dan dihentikan");
    if (vitestResult.signal)
      failures.push(`Proses Vitest dihentikan oleh sinyal ${vitestResult.signal}`);
    if (vitestResult.status !== null && vitestResult.status !== 0) {
      failures.push(`Proses Vitest gagal dengan kode ${String(vitestResult.status)}`);
    }
    if (
      vitestResult.status === null &&
      !vitestResult.spawnError &&
      !vitestResult.signal &&
      !vitestResult.timedOut
    ) {
      failures.push("Proses Vitest berakhir tanpa kode keluar");
    }
    if (vitestResult.parseErrors.length > 0) {
      for (const error of vitestResult.parseErrors)
        failures.push(`Pesan laporan Vitest rusak: ${error}`);
    }
    if (vitestResult.payloads.length === 0) {
      failures.push("Pesan laporan Vitest tidak ditemukan pada keluaran proses");
    } else if (vitestResult.payloads.length > 1) {
      failures.push(`Pesan laporan Vitest ganda: ${String(vitestResult.payloads.length)} payload`);
    }
    const expected = collectSuiteTests(
      root,
      "systems/platform/api",
      "test:integration",
      "WORKTREE",
    );
    let validation: ReturnType<typeof validateVitestReport> | null = null;
    if (vitestResult.payloads.length === 1) {
      try {
        validation = validateVitestReport(vitestResult.payloads[0], expected, root);
        if (!validation.ok) failures.push(...validation.violations);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (parsedArgs.emitReport && vitestResult.payloads.length === 1) {
      const serializedPayload = stringifyJson(vitestResult.payloads[0]);
      process.stdout.write("\n" + VITEST_REPORT_MARKER + serializedPayload + "\n");
    }
    const testFiles = validation?.summary.files ?? expected.files.length;
    const passedTests = validation?.summary.passed ?? 0;
    const skipped = validation?.summary.skipped ?? 0;
    const duplicates = validation?.duplicates.length ?? 0;
    console.log(
      `[ci] Platform database: ${failures.length === 0 ? "passed" : "failed"}, ${String(testFiles)} file tes, ${String(passedTests)} tes lulus, ${String(skipped)} terlewat, ${String(duplicates)} duplikat`,
    );
    if (failures.length > 0) {
      for (const failure of failures) console.error(sanitizeDiagnosticLine(failure));
      throw new Error("Validasi laporan Vitest integrasi Platform gagal");
    }
  } finally {
    try {
      server?.kill();
      if (started) docker(["stop", container]);
    } finally {
      for (const link of mcpNodeModulesLinks) removeNodeModulesLink(link);
      if (mcpBuildRoot) rmSync(mcpBuildRoot, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
