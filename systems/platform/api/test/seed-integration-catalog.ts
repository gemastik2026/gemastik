import "reflect-metadata";
import { ConfigService } from "@nestjs/config";
import { createDataSource } from "../src/database/data-source";
import { validateConfig } from "../src/config/configuration";
import { McpService } from "../src/mcp/mcp.service";

async function main() {
  const url = process.env["DATABASE_URL_TEST"];
  const endpoint = process.env["QA_MCP_ENDPOINT"];
  const bearerToken = process.env["QA_MCP_TOKEN"];
  if (!url || !endpoint || !bearerToken || url !== process.env["DATABASE_URL"]) {
    throw new Error("Isolated integration database and MCP endpoint required");
  }
  const dataSource = createDataSource({ url: url ?? "" });
  await dataSource.initialize();
  try {
    const [admin] = await dataSource.query<Array<{ id: string }>>(
      "select id from public.profiles where global_role = 'platform_admin' limit 1",
    );
    const [institution] = await dataSource.query<Array<{ id: string; slug: string }>>(
      "select id, slug from public.institutions where slug = 'ppid' limit 1",
    );
    const service = new McpService(
      dataSource,
      new ConfigService({ app: validateConfig(process.env) }),
    );
    const connection = await service.createConnection({
      actorId: requiredValue(admin).id,
      institutionId: requiredValue(institution).id,
      institutionSlug: requiredValue(institution).slug,
      portal: "platform",
      name: "QA PPID",
      endpoint,
      referenceAdapter: true,
      authType: "bearer_token",
      bearerToken,
    });
    await service.discover({
      actorId: requiredValue(admin).id,
      institutionId: requiredValue(institution).id,
      connectionId: connection.id,
    });
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
