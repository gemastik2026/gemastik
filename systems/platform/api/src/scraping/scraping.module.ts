import { Module } from "@nestjs/common";
import { PlatformScrapingController, WorkspaceScrapingController } from "./scraping.controller";
import { ScrapingService } from "./scraping.service";

@Module({
  controllers: [WorkspaceScrapingController, PlatformScrapingController],
  providers: [ScrapingService],
  exports: [ScrapingService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ScrapingModule {}
