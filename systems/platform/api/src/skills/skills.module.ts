import { Module } from "@nestjs/common";
import { StorageModule } from "../storage/storage.module";
import { PlatformSkillsController, WorkspaceSkillsController } from "./skills.controller";
import { SkillsService } from "./skills.service";

@Module({
  imports: [StorageModule],
  controllers: [WorkspaceSkillsController, PlatformSkillsController],
  providers: [SkillsService],
  exports: [SkillsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class SkillsModule {}
