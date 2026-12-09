import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { InstitutionLogosController } from "./institution-logos.controller";
import {
  PlatformAuditController,
  PlatformDashboardController,
  PlatformInstitutionsController,
  WorkspacesController,
} from "./workspaces.controller";
import { WorkspacesService } from "./workspaces.service";

@Module({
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
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class WorkspacesModule {}
