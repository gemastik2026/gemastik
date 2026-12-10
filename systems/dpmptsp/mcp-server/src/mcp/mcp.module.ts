import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createLogger, type Logger } from "../core/log";
import type { InstitutionMcpConfig } from "../core/config";
import { HealthController } from "../health/health.controller";
import { InstitutionApiClient } from "../institution/client";
import type { InstitutionClient } from "../institution/server";
import { McpBearerGuard } from "./mcp-bearer.guard";
import { McpController } from "./mcp.controller";
import { McpOriginGuard } from "./mcp-origin.guard";
import { McpRateLimitGuard } from "./mcp-rate-limit.guard";
import { McpSessionService } from "./mcp-session.service";
import { McpToolRegistry } from "./mcp-tool-registry.service";
import { INSTITUTION_CLIENT, MCP_LOGGER } from "./tokens";

@Module({
  controllers: [McpController, HealthController],
  providers: [
    {
      provide: INSTITUTION_CLIENT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): InstitutionClient => {
        const config = configService.getOrThrow<InstitutionMcpConfig>("mcp");
        return new InstitutionApiClient({
          baseUrl: config.apiInternalUrl,
          token: config.integrationToken,
          requestTimeoutMs: config.requestTimeoutMs,
        });
      },
    },
    {
      provide: MCP_LOGGER,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): Logger => {
        const config = configService.getOrThrow<InstitutionMcpConfig>("mcp");
        return createLogger(config.logLevel);
      },
    },
    McpToolRegistry,
    McpSessionService,
    McpOriginGuard,
    McpBearerGuard,
    McpRateLimitGuard,
  ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class McpModule {}
