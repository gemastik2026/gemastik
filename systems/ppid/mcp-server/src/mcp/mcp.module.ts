import { defineModule } from "../common/nest-module.js";
import { McpController } from "./mcp.controller.js";
import { McpGateway } from "./mcp.gateway.js";
import { McpAuthGuard, McpOriginGuard, McpRateLimitGuard } from "./mcp.guards.js";
import { McpHealthController } from "./mcp-health.controller.js";
import { ppidMcpProviders } from "./mcp.providers.js";

export const McpModule = defineModule("McpModule", {
  controllers: [McpController, McpHealthController],
  providers: [...ppidMcpProviders, McpGateway, McpOriginGuard, McpAuthGuard, McpRateLimitGuard],
});
