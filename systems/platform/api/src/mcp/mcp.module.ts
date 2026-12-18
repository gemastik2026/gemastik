import { defineModule } from "../common/nest-module";
import { McpController, McpManagementController, McpReferenceController } from "./mcp.controller";
import { McpService } from "./mcp.service";

export const McpModule = defineModule("McpModule", {
  controllers: [McpController, McpManagementController, McpReferenceController],
  providers: [McpService],
  exports: [McpService],
});
