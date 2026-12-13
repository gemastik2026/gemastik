import { Module } from "@nestjs/common";
import { StorageModule } from "../storage/storage.module";
import { LightRagModule } from "../lightrag/lightrag.module";
import { PlatformKnowledgeController, WorkspaceKnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { KnowledgeRetrievalService } from "./knowledge-retrieval.service";
import { KnowledgeAccessService } from "./knowledge-access.service";

@Module({
  imports: [StorageModule, LightRagModule],
  controllers: [WorkspaceKnowledgeController, PlatformKnowledgeController],
  providers: [KnowledgeService, KnowledgeAccessService, KnowledgeRetrievalService],
  exports: [KnowledgeService, KnowledgeAccessService, KnowledgeRetrievalService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class KnowledgeModule {}
