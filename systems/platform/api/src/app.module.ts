import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { validateConfig } from "./config/configuration";
import { DatabaseModule } from "./database/database.module";
import { AuthModule } from "./auth/auth.module";
import { WorkspacesModule } from "./workspaces/workspaces.module";
import { AgentsModule } from "./agents/agents.module";
import { McpModule } from "./mcp/mcp.module";
import { StorageModule } from "./storage/storage.module";
import { ConversationsModule } from "./conversations/conversations.module";
import { AttachmentsModule } from "./attachments/attachments.module";
import { KnowledgeModule } from "./knowledge/knowledge.module";
import { ScrapingModule } from "./scraping/scraping.module";
import { SkillsModule } from "./skills/skills.module";
import { HealthController } from "./health/health.controller";
import { PlatformHealthController } from "./health/platform-health.controller";
import { PreviewIdentityController } from "./health/preview-identity.controller";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: validateConfig(process.env) })],
    }),
    DatabaseModule,
    AuthModule,
    WorkspacesModule,
    AgentsModule,
    McpModule,
    StorageModule,
    ConversationsModule,
    AttachmentsModule,
    KnowledgeModule,
    ScrapingModule,
    SkillsModule,
  ],
  controllers: [HealthController, PlatformHealthController, PreviewIdentityController],
})
export class AppModule {}
