import { Module } from "@nestjs/common";
import { StorageModule } from "../storage/storage.module";
import {
  PlatformKnowledgeController,
  WorkspaceKnowledgeController,
} from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";

@Module({
  imports: [StorageModule],
  controllers: [WorkspaceKnowledgeController, PlatformKnowledgeController],
  providers: [KnowledgeService],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
