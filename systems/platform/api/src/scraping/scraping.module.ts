import { Module } from "@nestjs/common";
import {
  PlatformScrapingController,
  WorkspaceScrapingController,
} from "./scraping.controller";
import { ScrapingService } from "./scraping.service";

@Module({
  controllers: [WorkspaceScrapingController, PlatformScrapingController],
  providers: [ScrapingService],
  exports: [ScrapingService],
})
export class ScrapingModule {}
