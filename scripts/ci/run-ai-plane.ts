import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { extractTestEntries } from "./test-inventory.ts";
import { sanitizeDiagnosticLine } from "./vitest-stream.ts";

const root = process.cwd();
const aiRoot = path.join(root, "systems", "ai-plane");
const PYTHON = process.env["PYTHON"] ?? (process.platform === "win32" ? "python" : "python3");

interface Summary {
  label: string;
  status: "passed" | "failed";
  durationMs: number;
  tests: number | null;
  files: number | null;
}

interface RunOptions {
  cwd?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  tests?: number | null | undefined;
  files?: number | null | undefined;
}

interface RunResult {
  ok: boolean;
  output: string;
}

const summaries: Summary[] = [];
const failures: string[] = [];

function outputText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function statusText(value: unknown): string {
  if (value === undefined || value === null) return "unknown";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "unknown";
}

function failureCode(status: unknown, error: unknown): string {
  if (status !== undefined && status !== null) return statusText(status);
  if (error instanceof Error) return statusText(error.message);
  return statusText(error);
}

function commandAvailable(command: string): boolean {
  const result = spawnSync(command, ["--version"], { encoding: "utf8", shell: false });
  return !result.error && result.status === 0;
}

function writeSanitizedStream(
  target: NodeJS.WriteStream,
  text: string,
  env: NodeJS.ProcessEnv,
): void {
  if (text.length === 0) return;
  const sanitized = text
    .split(/\r?\n/)
    .map((line) => sanitizeDiagnosticLine(line, env))
    .join("\n");
  if (sanitized.length > 0) target.write(sanitized);
}

function run(label: string, command: string, args: string[], options: RunOptions = {}): RunResult {
  const started = Date.now();
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    ...(options.env ?? {}),
  };
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: childEnv,
  });
  const durationMs = Date.now() - started;
  writeSanitizedStream(process.stdout, outputText(result.stdout), childEnv);
  writeSanitizedStream(process.stderr, outputText(result.stderr), childEnv);
  const output = `${outputText(result.stdout)}\n${outputText(result.stderr)}`;
  const status = !result.error && result.status === 0 ? "passed" : "failed";
  summaries.push({
    label,
    status,
    durationMs,
    tests: options.tests ?? null,
    files: options.files ?? null,
  });
  console.log(`[ci] ${label}: ${status}, ${String(durationMs)} ms`);
  if (status === "failed") {
    failures.push(`${label} gagal dengan kode ${failureCode(result.status, result.error)}`);
  }
  return { ok: status === "passed", output };
}

function verifyPytest(
  label: string,
  files: string[],
  collection: RunResult,
  execution: RunResult,
): void {
  const collected = collection.output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("tests/") && line.includes("::"));
  const passed = new Set(
    execution.output
      .split(/\r?\n/)
      .map((line) => /^(tests\/.*?::.*?) PASSED\b/.exec(line)?.[1])
      .filter((item): item is string => typeof item === "string" && item.length > 0),
  );
  if (!collected.length || collected.length !== new Set(collected).size)
    failures.push(label + " kosong atau duplikat");
  for (const file of files) {
    const entries = extractTestEntries(readFileSync(path.join(aiRoot, file), "utf8"), file);
    if (!entries.length) failures.push("File tes kosong: " + file);
    for (const entry of entries) {
      if (
        !collected.some(
          (id) =>
            id.startsWith(file + "::") && id.split("[")[0]?.split("::").at(-1) === entry.title,
        )
      )
        failures.push("Tes tidak terkoleksi: " + entry.id);
    }
  }
  for (const id of collected)
    if (!passed.has(id)) failures.push("Tes tidak lulus atau dilewati: " + id);
  summaries.push({
    label,
    status: collected.length && passed.size === collected.length ? "passed" : "failed",
    durationMs: 0,
    tests: passed.size,
    files: files.length,
  });
}

function runSuite(label: string, files: string[], env: Record<string, string> = {}): void {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "ai-plane-pytest-"));
  try {
    const baseTemp = path.join(tempRoot, "basetemp");
    const args = [
      "-m",
      "pytest",
      "-p",
      "pytest_asyncio.plugin",
      "-p",
      "no:cacheprovider",
      "--basetemp",
      baseTemp,
      "--strict-config",
      "--strict-markers",
      "--color=no",
      "-W",
      "error",
    ];
    const testEnv: Record<string, string> = {
      ...env,
      PYTEST_DISABLE_PLUGIN_AUTOLOAD: "1",
      PYTEST_ADDOPTS: "",
      PYTEST_PLUGINS: "",
      PYTHONOPTIMIZE: "0",
      PYTHONWARNINGS: "error",
      PYTHONDONTWRITEBYTECODE: "1",
    };
    const collect = run("koleksi " + label, PYTHON, [...args, "--collect-only", "-q", ...files], {
      cwd: aiRoot,
      env: testEnv,
    });
    if (!collect.ok) return;
    const result = run(label, PYTHON, [...args, "-vv", ...files], { cwd: aiRoot, env: testEnv });
    verifyPytest(label, files, collect, result);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

const databaseTests = [
  "tests/integration/test_restore.py",
  "tests/integration/test_security_ledger.py",
];
const liveTests = new Set([
  "tests/integration/test_document_pipeline.py",
  "tests/failure/test_dependency_failures.py",
  "tests/failure/test_inference_children.py",
]);
function offlineTests(): string[] {
  return readdirSync(path.join(aiRoot, "tests"), { recursive: true, encoding: "utf8" })
    .map((file) => "tests/" + file.replace(/\\/g, "/"))
    .filter(
      (file) =>
        !file.startsWith("tests/acceptance/") &&
        /\/(?:test_[^/]+|[^/]+_test)\.py$/.test(file) &&
        !databaseTests.includes(file) &&
        !liveTests.has(file),
    )
    .sort();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPostgres(container: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const result = spawnSync("docker", ["exec", container, "pg_isready", "-U", "qa", "-d", "qa"], {
      encoding: "utf8",
    });
    if (result.status === 0) return;
    await sleep(1000);
  }
  throw new Error("Container PostgreSQL AI Plane tidak siap");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const integration = args.includes("--integration") || args.includes("--integration-only");
  const integrationOnly = args.includes("--integration-only");
  const imageIndex = args.indexOf("--postgres-image");
  let postgresImage: string | null = imageIndex >= 0 ? (args[imageIndex + 1] ?? null) : null;
  let builtPostgres = false;
  let container: string | null = null;
  let generatedFixtures: string | null = null;
  try {
    if (!commandAvailable(PYTHON)) {
      failures.push(`Python tidak ditemukan: ${PYTHON}`);
      return;
    }
    if (!integrationOnly) {
      generatedFixtures = mkdtempSync(path.join(tmpdir(), "ai-plane-generated-"));
      const quality = path.join(root, "scripts/ci/python-quality.ts");
      run("ruff format --check", process.execPath, [quality, "ruff", "format", "--check"]);
      run("ruff check", process.execPath, [quality, "ruff", "check", "--ignore-noqa"]);
      run("uji aturan Python", process.execPath, ["--test", "scripts/test-ci-python.ts"]);
      run("ty check", process.execPath, [quality, "ty", "check"]);
      run("pip check", PYTHON, ["-m", "pip", "check"]);
      run("verifikasi lock AI Plane", PYTHON, ["scripts/regenerate-ai-locks.py", "--check"]);
      run(
        "bangun fixture knowledge",
        PYTHON,
        ["tests/fixtures/build_knowledge_parse_fixtures.py"],
        {
          cwd: aiRoot,
          env: { AI_PLANE_GENERATED_FIXTURES: generatedFixtures },
        },
      );
      runSuite("pytest non-live", offlineTests(), {
        AI_PLANE_GENERATED_FIXTURES: generatedFixtures,
      });
      if (commandAvailable("bats")) {
        run("Bats skrip release", "bats", [
          "systems/ai-plane/tests/release/test_release_scripts.bats",
        ]);
      } else {
        failures.push("bats tidak tersedia untuk pengujian skrip release");
      }
      run("evaluasi knowledge", process.execPath, [
        "--test",
        "scripts/lib/knowledge-evaluation.test.ts",
      ]);
    }

    if (integration) {
      if (!postgresImage) {
        postgresImage = `ci-ai-plane-postgres-${String(process.pid)}`;
        const build = run("build image PostgreSQL AI", "docker", [
          "build",
          "-t",
          postgresImage,
          "systems/ai-plane/postgres",
        ]);
        builtPostgres = build.ok;
        if (!build.ok) return;
      }
      const containerName = `quality-ai-${String(process.env["GITHUB_RUN_ID"] ?? process.pid)}-${process.env["GITHUB_RUN_ATTEMPT"] ?? "0"}`;
      container = containerName;
      const runId = process.env["GITHUB_RUN_ID"];
      const runAttempt = process.env["GITHUB_RUN_ATTEMPT"];
      const start = run("mulai PostgreSQL AI sementara", "docker", [
        "run",
        "-d",
        "--name",
        containerName,
        ...(runId && runAttempt
          ? ["--label", `gemastik.ephemeral.run=${runId}-${runAttempt}`]
          : []),
        "-e",
        "POSTGRES_USER=qa",
        "-e",
        "POSTGRES_PASSWORD=quality-isolated-password",
        "-e",
        "POSTGRES_DB=qa",
        "-p",
        "127.0.0.1::5432",
        "-v",
        `${path.join(aiRoot, "migrations")}:/docker-entrypoint-initdb.d:ro`,
        postgresImage,
      ]);
      if (!start.ok) return;
      await waitForPostgres(containerName);
      const portResult = spawnSync("docker", ["port", containerName, "5432/tcp"], {
        encoding: "utf8",
      });
      const port = outputText(portResult.stdout).trim().split(":").at(-1);
      if (!port) {
        failures.push("Port PostgreSQL AI sementara tidak ditemukan");
        return;
      }
      const dbEnv: Record<string, string> = {
        AI_PLANE_TEST_DATABASE_CONTAINER: containerName,
        AI_PLANE_TEST_DATABASE_URL: `postgresql://qa:quality-isolated-password@127.0.0.1:${port}/qa`,
        TMPDIR: "/tmp",
        TMP: "/tmp",
        TEMP: "/tmp",
      };
      runSuite("pytest integrasi database", databaseTests, dbEnv);
    }
  } finally {
    if (container) {
      spawnSync("docker", ["rm", "-fv", container], { encoding: "utf8" });
    }
    if (builtPostgres && postgresImage) {
      spawnSync("docker", ["rmi", "-f", postgresImage], { encoding: "utf8" });
    }
    if (generatedFixtures !== null && existsSync(generatedFixtures)) {
      rmSync(generatedFixtures, { recursive: true, force: true });
    }
    if (failures.length > 0) {
      for (const failure of failures) console.error(failure);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
