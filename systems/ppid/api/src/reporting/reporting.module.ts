import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ReportingService } from "./reporting.service";
import { AdminDashboardController } from "./reporting.controller";

@Module({
  imports: [AuthModule],
  controllers: [AdminDashboardController],
  providers: [ReportingService],
  exports: [ReportingService],
})
export class ReportingModule {}
