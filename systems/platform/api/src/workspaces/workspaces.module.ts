import { AuthModule } from "../auth/auth.module";
import { defineModule } from "../common/nest-module";
import { StorageModule } from "../storage/storage.module";
import { InstitutionLogosController } from "./institution-logos.controller";
import {
  PlatformAuditController,
  PlatformDashboardController,
  PlatformInstitutionsController,
  WorkspacesController,
} from "./workspaces.controller";
import { WorkspacesService } from "./workspaces.service";

export const WorkspacesModule = defineModule("WorkspacesModule", {
  imports: [AuthModule, StorageModule],
  controllers: [
    WorkspacesController,
    PlatformAuditController,
    PlatformDashboardController,
    PlatformInstitutionsController,
    InstitutionLogosController,
  ],
  providers: [WorkspacesService],
  exports: [WorkspacesService],
});
