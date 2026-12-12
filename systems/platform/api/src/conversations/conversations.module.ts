import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { ConversationsController } from "./conversations.controller";
import { FormDraftsController } from "./form-drafts.controller";
import { FormMcpController } from "./form-mcp.controller";
import { ReadAppMcpController } from "./read-app-mcp.controller";
import { McpAppSessionService } from "./agent/mcp-app-session.service";
import { ConversationsService } from "./conversations.service";
import { OllamaService } from "./ollama.service";
import { AgentRuntimeService } from "./agent/agent-runtime.service";
import { AgentMcpLoader } from "./agent/agent-mcp";
import { AgentOperationsService } from "./agent/ppid-operations.service";
import { SkillRuntimeLoader } from "./agent/skill-runtime";
import { ServiceRegistryService } from "./agent/service-registry.service";
import { FormDraftsService } from "./agent/form-drafts.service";

@Module({
  imports: [AuthModule, StorageModule, KnowledgeModule],
  controllers: [
    ConversationsController,
    FormDraftsController,
    FormMcpController,
    ReadAppMcpController,
  ],
  providers: [
    ConversationsService,
    OllamaService,
    AgentRuntimeService,
    AgentMcpLoader,
    AgentOperationsService,
    SkillRuntimeLoader,
    ServiceRegistryService,
    FormDraftsService,
    McpAppSessionService,
  ],
  exports: [ConversationsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ConversationsModule {}
