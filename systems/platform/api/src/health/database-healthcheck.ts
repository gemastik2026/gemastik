import { Client } from "pg";

export async function checkDatabaseHealth(
  connectionString: string | undefined,
  timeoutMs = 3_000,
): Promise<number> {
  if (!connectionString) {
    process.stderr.write("Healthcheck failed: DATABASE_URL is not set\n");
    return 1;
  }
  const client = new Client({ connectionString, connectionTimeoutMillis: timeoutMs });
  try {
    await client.connect();
    await client.query("SELECT 1");
    await client.end();
    return 0;
  } catch (error) {
    await client.end().catch(() => undefined);
    process.stderr.write(
      `Healthcheck failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}
