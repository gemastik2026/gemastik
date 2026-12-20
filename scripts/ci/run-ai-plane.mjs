import { spawnSync } from "node:child_process";
import { existsSync, rmSync, appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = process.cwd();
const aiRoot = path.join(root, "systems", "ai-plane");
const PYTHON = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const summaries = [];
const failures = [];

function commandAvailable(command) {
  const result = spawnSync(command, ["--version"], { encoding: "utf8", shell: false });
  return !result.error && result.status === 0;
}

function run(label, command, args, options = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  const durationMs = Date.now() - started;
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const status = !result.error && result.status === 0 ? "passed" : "failed";
  summaries.push({
    label,
    status,
    durationMs,
    tests: options.tests ?? null,
    files: options.files ?? null,
  });
  console.log(`[ci] ${label}: ${status}, ${durationMs} ms`);
  if (status === "failed") {
    failures.push(
      `${label} gagal dengan kode ${String(result.status ?? result.error?.message ?? "unknown")}`,
    );
  }
  return { ok: status === "passed", output };
}

function countCollected(output) {
  return output.split(/\r?\n/).filter((line) => /::/.test(line) && !/^\s*$/.test(line)).length;
}

function parsePytestCounts(output, label) {
  const passed = Number(/(\d+)\s+passed/.exec(output)?.[1] ?? 0);
  const failed = Number(/(\d+)\s+failed/.exec(output)?.[1] ?? 0);
  const skipped = Number(/(\d+)\s+skipped/.exec(output)?.[1] ?? 0);
  if (failed > 0) failures.push(`${label} memiliki ${failed} tes gagal`);
  return { passed, failed, skipped };
}

function checkCollectedByDirectory(output, directories) {
  const counts = new Map(directories.map((dir) => [dir, 0]));
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes("::")) continue;
    for (const dir of directories) {
      if (line.startsWith(`${dir}/`)) counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
  }
  const empty = directories.filter((dir) => (counts.get(dir) ?? 0) === 0);
  return { counts, empty };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPostgres(container) {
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

async function main() {
  const args = process.argv.slice(2);
  const integration = args.includes("--integration") || args.includes("--integration-only");
  const integrationOnly = args.includes("--integration-only");
  const imageIndex = args.indexOf("--postgres-image");
  let postgresImage = imageIndex >= 0 ? args[imageIndex + 1] : null;
  let builtPostgres = false;
  let container = null;
  const generatedFixtures = path.join(aiRoot, "tests", "fixtures", "generated");
  try {
    if (!commandAvailable(PYTHON)) {
      failures.push(`Python tidak ditemukan: ${PYTHON}`);
      return;
    }
    if (!integrationOnly) {
      if (commandAvailable("ruff")) {
        run("ruff format --check", "ruff", ["format", "--check", "."], { cwd: aiRoot });
        run("ruff check", "ruff", ["check", ".", "--ignore-noqa"], { cwd: aiRoot });
      } else {
        failures.push("Ruff tidak tersedia untuk pemeriksaan AI Plane");
      }
      run("verifikasi lock AI Plane", PYTHON, ["scripts/regenerate-ai-locks.py", "--check"]);
      run(
        "bangun fixture knowledge",
        PYTHON,
        ["tests/fixtures/build_knowledge_parse_fixtures.py"],
        {
          cwd: aiRoot,
        },
      );
      const unitDirs = [
        "tests/unit",
        "tests/contract",
        "tests/failure",
        "tests/security",
        "tests/release",
      ];
      const collect = run(
        "koleksi Pytest non-live",
        PYTHON,
        [
          "-m",
          "pytest",
          "--collect-only",
          "-q",
          ...unitDirs,
          "tests/integration/test_compose_profile.py",
        ],
        { cwd: aiRoot },
      );
      if (collect.ok) {
        const { empty } = checkCollectedByDirectory(collect.output, unitDirs);
        if (empty.length > 0) {
          failures.push(`Suite wajib kosong atau terlewat: ${empty.join(", ")}`);
        }
        const total = countCollected(collect.output);
        summaries.push({
          label: "jumlah tes terkoleksi",
          status: total > 0 ? "passed" : "failed",
          durationMs: 1,
          tests: total,
          files: unitDirs.length,
        });
      }
      const unitRun = run(
        "pytest non-live",
        PYTHON,
        ["-m", "pytest", "-q", ...unitDirs, "tests/integration/test_compose_profile.py"],
        { cwd: aiRoot },
      );
      if (unitRun.ok) {
        const counts = parsePytestCounts(unitRun.output, "pytest non-live");
        if (counts.passed === 0) failures.push("pytest non-live tidak menjalankan tes wajib");
      }
      if (commandAvailable("bats")) {
        run("Bats skrip release", "bats", [
          "systems/ai-plane/tests/release/test_release_scripts.bats",
        ]);
      } else {
        failures.push("bats tidak tersedia untuk pengujian skrip release");
      }
      run("evaluasi knowledge", process.execPath, [
        "--test",
        "scripts/lib/knowledge-evaluation.test.mjs",
      ]);
    }

    if (integration) {
      if (!integrationOnly) {
        run(
          "bangun fixture knowledge",
          PYTHON,
          ["tests/fixtures/build_knowledge_parse_fixtures.py"],
          {
            cwd: aiRoot,
          },
        );
      }
      if (!postgresImage) {
        postgresImage = `ci-ai-plane-postgres-${process.pid}`;
        const build = run("build image PostgreSQL AI", "docker", [
          "build",
          "-t",
          postgresImage,
          "systems/ai-plane/postgres",
        ]);
        builtPostgres = build.ok;
        if (!build.ok) return;
      }
      container = `quality-ai-${process.env.GITHUB_RUN_ID ?? process.pid}-${process.env.GITHUB_RUN_ATTEMPT ?? "0"}`;
      const start = run("mulai PostgreSQL AI sementara", "docker", [
        "run",
        "-d",
        "--name",
        container,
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
      await waitForPostgres(container);
      const portResult = spawnSync("docker", ["port", container, "5432/tcp"], { encoding: "utf8" });
      const port = (portResult.stdout ?? "").trim().split(":").at(-1);
      if (!port) {
        failures.push("Port PostgreSQL AI sementara tidak ditemukan");
        return;
      }
      const dbEnv = {
        AI_PLANE_TEST_DATABASE_CONTAINER: container,
        AI_PLANE_TEST_DATABASE_URL: `postgresql://qa:quality-isolated-password@127.0.0.1:${port}/qa`,
      };
      const collectIntegration = run(
        "koleksi Pytest integrasi database",
        PYTHON,
        [
          "-m",
          "pytest",
          "--collect-only",
          "-q",
          "tests/integration/test_restore.py",
          "tests/integration/test_security_ledger.py",
        ],
        { cwd: aiRoot, env: dbEnv },
      );
      if (collectIntegration.ok && countCollected(collectIntegration.output) === 0) {
        failures.push("Suite integrasi database AI Plane kosong");
      }
      const integrationRun = run(
        "pytest integrasi database",
        PYTHON,
        [
          "-m",
          "pytest",
          "-q",
          "tests/integration/test_restore.py",
          "tests/integration/test_security_ledger.py",
        ],
        { cwd: aiRoot, env: dbEnv },
      );
      if (integrationRun.ok) {
        const counts = parsePytestCounts(integrationRun.output, "pytest integrasi database");
        if (counts.passed === 0)
          failures.push("Suite integrasi database tidak menjalankan tes wajib");
        if (counts.skipped > 0) failures.push("Suite integrasi database memiliki tes terlewat");
      }
    }
  } finally {
    if (container) {
      spawnSync("docker", ["rm", "-f", container], { encoding: "utf8" });
    }
    if (builtPostgres && postgresImage) {
      spawnSync("docker", ["rmi", "-f", postgresImage], { encoding: "utf8" });
    }
    if (existsSync(generatedFixtures)) {
      rmSync(generatedFixtures, { recursive: true, force: true });
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const lines = [
        "## Pemeriksaan AI Plane",
        "",
        "| Unit | Status | Waktu | Tes |",
        "| --- | --- | ---: | ---: |",
        ...summaries.map(
          (summary) =>
            `| ${summary.label} | ${summary.status} | ${summary.durationMs} ms | ${summary.tests ?? "-"} |`,
        ),
        "",
      ];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
    }
    if (failures.length > 0) {
      for (const failure of failures) console.error(failure);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
