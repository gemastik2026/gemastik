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

type DockerResult = {
  status: number;
  stdout: string;
  stderr: string;
  error: Error | undefined;
};

type SetupResources = {
  container: string | null;
  databaseFileCreated: boolean;
  uploadRootCreated: boolean;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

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

function docker(args: string[]): DockerResult {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  const stdout: unknown = result.stdout;
  const stderr: unknown = result.stderr;
  return {
    status: result.status ?? 1,
    stdout: typeof stdout === "string" ? stdout : "",
    stderr: typeof stderr === "string" ? stderr : "",
    error: result.error,
  };
}

function dockerFailureDetail(result: DockerResult): string {
  if (result.error) return result.error.message;
  const stderr = result.stderr.trim();
  if (stderr) return stderr;
  const stdout = result.stdout.trim();
  if (stdout) return stdout;
  return `docker exited with status ${String(result.status)}`;
}

function dockerFailureCause(result: DockerResult): Error {
  if (result.error) return result.error;
  return new Error(dockerFailureDetail(result));
}

function dockerSetupError(action: string, result: DockerResult): Error {
  return new Error(
    `${action}. Ensure Docker is installed and running, or set ` +
      "PPID_TEST_DATABASE_URL to an external PostgreSQL database. " +
      `Detail: ${dockerFailureDetail(result)}`,
    { cause: dockerFailureCause(result) },
  );
}

function setupError(action: string, container: string | null, error: unknown): Error {
  const target = container
    ? `PostgreSQL test container "${container}"`
    : "PostgreSQL test database from PPID_TEST_DATABASE_URL";
  const hint = container
    ? " Ensure Docker is installed and running, or set PPID_TEST_DATABASE_URL " +
      "to an external PostgreSQL database."
    : " Ensure PPID_TEST_DATABASE_URL points to a reachable PostgreSQL database " +
      "that the test suite may use.";
  return new Error(`${action} ${target}.${hint} Detail: ${errorMessage(error)}`, {
    cause: error,
  });
}

function validateExternalDatabaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new Error(
      "PPID_TEST_DATABASE_URL is not a valid PostgreSQL connection URL. " +
        "Set a postgres:// or postgresql:// URL, or unset it to let the test suite " +
        "start a Docker PostgreSQL container.",
      { cause: error },
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `PPID_TEST_DATABASE_URL has unsupported protocol "${parsed.protocol}". ` +
        "Set a postgres:// or postgresql:// URL, or unset it to let the test suite " +
        "start a Docker PostgreSQL container.",
      { cause: new Error(`Unsupported PostgreSQL URL protocol: ${parsed.protocol}`) },
    );
  }
  return value;
}

async function waitForPostgres(container: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastFailure: Error | undefined;
  while (Date.now() < deadline) {
    const result = docker(["exec", container, "pg_isready", "-U", "ppid", "-d", "ppid"]);
    if (result.status === 0) return;
    lastFailure = dockerFailureCause(result);
    if (result.error || result.status === 125 || result.status === 126 || result.status === 127) {
      break;
    }
    await delay(500);
  }
  const message =
    `PostgreSQL test container "${container}" did not become ready. ` +
    "Ensure Docker is installed and running, or set PPID_TEST_DATABASE_URL " +
    "to an external PostgreSQL database." +
    (lastFailure ? ` Detail: ${lastFailure.message}` : "");
  throw lastFailure ? new Error(message, { cause: lastFailure }) : new Error(message);
}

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
      await delay(500);
    }
  }
  if (lastError === undefined) {
    throw new Error("PostgreSQL test database did not become available before the timeout");
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`PostgreSQL test database did not become available: ${errorMessage(lastError)}`, {
        cause: lastError,
      });
}

function cleanupDockerError(container: string, result: DockerResult): Error {
  const detail = dockerFailureDetail(result);
  return new Error(
    `Unable to remove PostgreSQL test container "${container}" with docker rm -f ` +
      `(status ${String(result.status)}): ${detail}`,
    { cause: dockerFailureCause(result) },
  );
}

function reportCleanupFailure(error: unknown): void {
  const message = errorMessage(error);
  const cause = error instanceof Error ? error.cause : undefined;
  const causeMessage = cause === undefined ? undefined : errorMessage(cause);
  const causeDetail =
    causeMessage !== undefined && !message.includes(causeMessage)
      ? ` (cause: ${causeMessage})`
      : "";
  process.stderr.write(`PPID test cleanup warning: ${message}${causeDetail}\n`);
}

function cleanupResources(resources: SetupResources): void {
  if (resources.container) {
    const container = resources.container;
    const result = docker(["rm", "-f", container]);
    if (result.status === 0 && !result.error) {
      resources.container = null;
    } else {
      reportCleanupFailure(cleanupDockerError(container, result));
    }
  }
  if (resources.databaseFileCreated) {
    try {
      rmSync(DATABASE_FILE, { force: true });
      resources.databaseFileCreated = false;
    } catch (error) {
      reportCleanupFailure(error);
    }
  }
  if (resources.uploadRootCreated) {
    try {
      rmSync(UPLOAD_ROOT, { recursive: true, force: true });
      resources.uploadRootCreated = false;
    } catch (error) {
      reportCleanupFailure(error);
    }
  }
}

export default async function setup(): Promise<() => void> {
  const resources: SetupResources = {
    container: null,
    databaseFileCreated: false,
    uploadRootCreated: false,
  };

  try {
    let databaseUrl = process.env["PPID_TEST_DATABASE_URL"]?.trim() ?? "";

    if (databaseUrl) {
      validateExternalDatabaseUrl(databaseUrl);
    } else {
      const container = `ppid-api-test-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
      resources.container = container;
      let port: number;
      try {
        port = await freePort();
      } catch (error) {
        throw new Error(
          "Unable to allocate a local port for the PostgreSQL test container. " +
            "Ensure local networking is available, or set PPID_TEST_DATABASE_URL " +
            `to an external PostgreSQL database. Detail: ${errorMessage(error)}`,
          { cause: error },
        );
      }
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
        throw dockerSetupError(`Unable to start PostgreSQL test container "${container}"`, result);
      }
      databaseUrl = `postgres://ppid:ppid@127.0.0.1:${String(port)}/ppid`;
      await waitForPostgres(container);
    }

    process.env["DATABASE_URL"] = databaseUrl;
    resources.databaseFileCreated = true;
    writeFileSync(DATABASE_FILE, databaseUrl, { encoding: "utf8" });
    resources.uploadRootCreated = true;
    mkdirSync(UPLOAD_ROOT, { recursive: true });
    if (existsSync(join(UPLOAD_ROOT, "applications"))) {
      rmSync(join(UPLOAD_ROOT, "applications"), { recursive: true, force: true });
    }

    const dataSource = await initializeDataSourceWithRetry().catch((error: unknown) => {
      throw setupError("Unable to connect to", resources.container, error);
    });
    try {
      try {
        await dataSource.query("DROP SCHEMA IF EXISTS ppid CASCADE");
        await dataSource.query("DROP TABLE IF EXISTS public.ppid_migrations CASCADE");
        await dataSource.runMigrations({ transaction: "each" });
        await ensureFirstAdmin(dataSource, {
          username: "admin-test",
          password: "password-test-123",
          environment: "test",
        });
      } catch (error) {
        throw setupError("Unable to prepare", resources.container, error);
      }
    } finally {
      await dataSource.destroy();
    }

    return () => {
      cleanupResources(resources);
    };
  } catch (error) {
    cleanupResources(resources);
    throw error;
  }
}
