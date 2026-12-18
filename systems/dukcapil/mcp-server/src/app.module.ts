import { defineModule } from "./common/nest-module";
import { ConfigModule, ConfigService } from "@nestjs/config";
import type { InstitutionMcpConfig } from "./config/configuration";
import { loadConfig } from "./config/configuration";
import { InstitutionApiClient } from "./institution/client";
import { McpLogger } from "./logging/mcp-logger";
import { McpController } from "./mcp/mcp.controller";
import { McpService } from "./mcp/mcp.service";
import { McpAuthGuard, OriginGuard, RateLimitGuard } from "./security/guards";
import { HealthController } from "./health/health.controller";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: loadConfig(process.env) })],
    }),
  ],
  controllers: [McpController, HealthController],
  providers: [
    McpLogger,
    McpService,
    OriginGuard,
    McpAuthGuard,
    RateLimitGuard,
    {
      provide: InstitutionApiClient,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const config = configService.getOrThrow<InstitutionMcpConfig>("app");
        return new InstitutionApiClient({
          baseUrl: config.apiInternalUrl,
          token: config.integrationToken,
          requestTimeoutMs: config.requestTimeoutMs,
        });
      },
    },
  ],
});
