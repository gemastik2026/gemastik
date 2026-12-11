import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { ConversationsController } from "./conversations.controller";
import { ConversationsService } from "./conversations.service";
import { OllamaService } from "./ollama.service";
import { AgentRuntimeService } from "./agent/agent-runtime.service";
import { AgentMcpLoader } from "./agent/agent-mcp";
import { PpidOperationsService } from "./agent/ppid-operations.service";
import { SkillRuntimeLoader } from "./agent/skill-runtime";

@Module({
  imports: [AuthModule, StorageModule, KnowledgeModule],
  controllers: [ConversationsController],
  providers: [
    ConversationsService,
    OllamaService,
    AgentRuntimeService,
    AgentMcpLoader,
    PpidOperationsService,
    SkillRuntimeLoader,
  ],
  exports: [ConversationsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ConversationsModule {}
