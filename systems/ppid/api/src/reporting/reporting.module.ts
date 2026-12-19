import { defineModule } from "../common/nest-module";
import { AuthModule } from "../auth/auth.module";
import { ReportingService } from "./reporting.service";
import { AdminDashboardController } from "./reporting.controller";

export const ReportingModule = defineModule("ReportingModule", {
  imports: [AuthModule],
  controllers: [AdminDashboardController],
  providers: [ReportingService],
  exports: [ReportingService],
});
