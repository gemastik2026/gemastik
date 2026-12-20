import { Module } from "@nestjs/common";
import { StorageModule } from "../storage/storage.module";
import { PlatformScrapingController, WorkspaceScrapingController } from "./scraping.controller";
import { ScrapingService } from "./scraping.service";

@Module({
  imports: [StorageModule],
  controllers: [WorkspaceScrapingController, PlatformScrapingController],
  providers: [ScrapingService],
  exports: [ScrapingService],
})
export class ScrapingModule {}
