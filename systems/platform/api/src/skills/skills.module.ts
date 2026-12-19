import { defineModule } from "../common/nest-module";
import { StorageModule } from "../storage/storage.module";
import { PlatformSkillsController, WorkspaceSkillsController } from "./skills.controller";
import { SkillsService } from "./skills.service";

export const SkillsModule = defineModule("SkillsModule", {
  imports: [StorageModule],
  controllers: [WorkspaceSkillsController, PlatformSkillsController],
  providers: [SkillsService],
  exports: [SkillsService],
});
