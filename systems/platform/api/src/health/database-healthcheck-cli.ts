import { checkDatabaseHealth } from "./database-healthcheck";

async function main(): Promise<void> {
  process.exitCode = await checkDatabaseHealth(process.env["DATABASE_URL"]);
}

void main();
