import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { json } from "express";
import { AppModule } from "./app.module.js";
import type { PpidMcpConfig } from "./core/config.js";
import { McpExceptionFilter } from "./mcp/mcp-exception.filter.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  const config = app.get(ConfigService).getOrThrow<PpidMcpConfig>("app");

  app.use(json({ limit: "24mb" }));
  app.useGlobalFilters(new McpExceptionFilter());
  app.enableShutdownHooks();

  await app.listen(config.port, "0.0.0.0");
  process.stdout.write(`PPID MCP server listening on port ${String(config.port)}\n`);
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
