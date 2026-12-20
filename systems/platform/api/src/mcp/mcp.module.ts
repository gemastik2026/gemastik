import { Module } from "@nestjs/common";
import { McpController, McpManagementController, McpReferenceController } from "./mcp.controller";
import { McpService } from "./mcp.service";

@Module({
  controllers: [McpController, McpManagementController, McpReferenceController],
  providers: [McpService],
  exports: [McpService],
})
export class McpModule {}
