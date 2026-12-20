import "reflect-metadata";
import { createDataSource } from "../database/data-source";
import { ensureFirstAdmin } from "./bootstrap-admin";

async function main() {
  const environment =
    process.env["ENVIRONMENT"] === "production" || process.env["NODE_ENV"] === "production"
      ? "production"
      : process.env["NODE_ENV"] === "test"
        ? "test"
        : "development";

  const dataSource = createDataSource();
  await dataSource.initialize();
  try {
    const result = await ensureFirstAdmin(dataSource, {
      username: process.env["FIRST_ADMIN_USERNAME"],
      password: process.env["FIRST_ADMIN_PASSWORD"],
      environment,
    });
    process.stdout.write(
      result === "created"
        ? "PPID bootstrap: first administrator created.\n"
        : result === "preserved"
          ? "PPID bootstrap: existing administrator preserved.\n"
          : "PPID bootstrap: no administrator credentials supplied.\n",
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
