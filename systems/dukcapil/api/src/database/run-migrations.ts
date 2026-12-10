import "reflect-metadata";
import { createDataSource } from "./data-source";

async function main() {
  const dataSource = createDataSource();
  await dataSource.initialize();
  try {
    const applied = await dataSource.runMigrations({ transaction: "each" });
    process.stdout.write(
      applied.length === 0
        ? "No pending Dukcapil migrations.\n"
        : `Applied Dukcapil migrations: ${applied.map((item) => item.name).join(", ")}\n`,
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
