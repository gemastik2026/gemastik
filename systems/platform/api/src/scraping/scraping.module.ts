import { defineModule } from "../common/nest-module";
import { StorageModule } from "../storage/storage.module";
import { PlatformScrapingController, WorkspaceScrapingController } from "./scraping.controller";
import { ScrapingService } from "./scraping.service";

export const ScrapingModule = defineModule("ScrapingModule", {
  imports: [StorageModule],
  controllers: [WorkspaceScrapingController, PlatformScrapingController],
  providers: [ScrapingService],
  exports: [ScrapingService],
});
