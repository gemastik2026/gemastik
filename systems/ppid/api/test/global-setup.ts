import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataSource } from "../src/database/data-source";
import { ensureFirstAdmin } from "../src/bootstrap/bootstrap-admin";

const DATABASE_FILE = join(__dirname, ".database-url");
const UPLOAD_ROOT = join(tmpdir(), "ppid-api-tests");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
    server.on("error", reject);
  });
}

function docker(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function waitForPostgres(container: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const result = docker(["exec", container, "pg_isready", "-U", "ppid", "-d", "ppid"]);
    if (result.status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("PostgreSQL test container did not become ready");
}

/**
 * The official postgres entrypoint briefly accepts connections during init and
 * then restarts once. Retry the real connection so a readiness probe cannot
 * race the restart and break the whole test run.
 */
async function initializeDataSourceWithRetry() {
  const deadline = Date.now() + 60_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const candidate = createDataSource();
    try {
      await candidate.initialize();
      return candidate;
    } catch (error) {
      lastError = error;
      if (candidate.isInitialized) {
        await candidate.destroy().catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("PostgreSQL test database did not become available");
}

export default async function setup(): Promise<() => void> {
  let container: string | null = null;
  let databaseUrl = process.env.PPID_TEST_DATABASE_URL?.trim() ?? "";

  if (!databaseUrl) {
    container = `ppid-api-test-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
    const port = await freePort();
    const result = docker([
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
    if (result.status !== 0) {
      throw new Error(`Unable to start PostgreSQL test container: ${result.stderr}`);
    }
    databaseUrl = `postgres://ppid:ppid@127.0.0.1:${String(port)}/ppid`;
    await waitForPostgres(container);
  }

  process.env.DATABASE_URL = databaseUrl;
  writeFileSync(DATABASE_FILE, databaseUrl, { encoding: "utf8" });
  mkdirSync(UPLOAD_ROOT, { recursive: true });
  if (existsSync(join(UPLOAD_ROOT, "applications"))) {
    rmSync(join(UPLOAD_ROOT, "applications"), { recursive: true, force: true });
  }

  const dataSource = await initializeDataSourceWithRetry();
  try {
    // The test database is disposable. Rebuild the PPID schema so a previous
    // failed run cannot hide behind a stale migration table.
    await dataSource.query("DROP SCHEMA IF EXISTS ppid CASCADE");
    await dataSource.query("DROP TABLE IF EXISTS public.ppid_migrations CASCADE");
    await dataSource.runMigrations({ transaction: "each" });
    await ensureFirstAdmin(dataSource, {
      username: "admin-test",
      password: "password-test-123",
      environment: "test",
    });
  } finally {
    await dataSource.destroy();
  }

  return () => {
    rmSync(DATABASE_FILE, { force: true });
    rmSync(UPLOAD_ROOT, { recursive: true, force: true });
    if (container) {
      docker(["rm", "-f", container]);
    }
  };
}
