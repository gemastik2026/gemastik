import { ConfigModule } from "@nestjs/config";
import { defineModule } from "../common/nest-module";
import { validateConfig } from "../config/configuration";
import { DatabaseModule } from "../database/database.module";
import { StorageModule } from "../storage/storage.module";
import { LightRagModule } from "../lightrag/lightrag.module";
import { AttachmentWorkerService } from "./attachment-worker.service";
import { KnowledgeWorkerService } from "./knowledge-worker.service";
import { ScrapingWorkerService } from "./scraping-worker.service";

export const WorkerModule = defineModule("WorkerModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: validateConfig(process.env) })],
    }),
    DatabaseModule,
    StorageModule,
    LightRagModule,
  ],
  providers: [AttachmentWorkerService, KnowledgeWorkerService, ScrapingWorkerService],
});
