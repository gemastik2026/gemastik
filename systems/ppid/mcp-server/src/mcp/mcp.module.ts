import { Module } from "@nestjs/common";
import { McpController } from "./mcp.controller.js";
import { McpGateway } from "./mcp.gateway.js";
import { McpAuthGuard, McpOriginGuard, McpRateLimitGuard } from "./mcp.guards.js";
import { McpHealthController } from "./mcp-health.controller.js";
import { ppidMcpProviders } from "./mcp.providers.js";

@Module({
  controllers: [McpController, McpHealthController],
  providers: [...ppidMcpProviders, McpGateway, McpOriginGuard, McpAuthGuard, McpRateLimitGuard],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class McpModule {}
