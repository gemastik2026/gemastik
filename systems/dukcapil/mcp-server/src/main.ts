import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import type { InstitutionMcpConfig } from "./config/configuration";
import { configureApp } from "./app.setup";
import { McpLogger } from "./logging/mcp-logger";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  const config = app.get(ConfigService).getOrThrow<InstitutionMcpConfig>("app");
  configureApp(app);
  await app.listen(config.port, "0.0.0.0");
  app.get(McpLogger).log({ event: "started" });
  process.stdout.write(`Dukcapil MCP server listening on port ${String(config.port)}\n`);
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
