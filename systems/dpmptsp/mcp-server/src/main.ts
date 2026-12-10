import "reflect-metadata";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import express from "express";
import { AppModule } from "./app.module";
import type { InstitutionMcpConfig } from "./core/config";
import { MCP_LOGGER, type McpLogger } from "./mcp/tokens";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  app.use(express.json({ limit: "24mb" }));
  app.enableShutdownHooks();

  const config = app.get(ConfigService).getOrThrow<InstitutionMcpConfig>("mcp");
  const logger = app.get<McpLogger>(MCP_LOGGER);
  await app.listen(config.port, "0.0.0.0");
  logger({ event: "started" });
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
