import { defineModule } from "../common/nest-module";
import { StorageModule } from "../storage/storage.module";
import { LightRagModule } from "../lightrag/lightrag.module";
import { PlatformKnowledgeController, WorkspaceKnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { KnowledgeRetrievalService } from "./knowledge-retrieval.service";
import { KnowledgeAccessService } from "./knowledge-access.service";

export const KnowledgeModule = defineModule("KnowledgeModule", {
  imports: [StorageModule, LightRagModule],
  controllers: [WorkspaceKnowledgeController, PlatformKnowledgeController],
  providers: [KnowledgeService, KnowledgeAccessService, KnowledgeRetrievalService],
  exports: [KnowledgeService, KnowledgeAccessService, KnowledgeRetrievalService],
});
