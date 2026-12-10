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
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ReportingModule {}
