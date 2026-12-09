import "reflect-metadata";
import { createDataSource } from "./data-source";

async function main() {
  const dataSource = createDataSource();
  await dataSource.initialize();
  try {
    const applied = await dataSource.runMigrations({ transaction: "each" });
    process.stdout.write(
      applied.length === 0
        ? "No pending migrations.\n"
        : `Applied migrations: ${applied.map((item) => item.name).join(", ")}\n`,
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
