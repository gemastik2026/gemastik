import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  DashboardActivityQueryDto,
  DashboardPerformanceQueryDto,
  RecentQueryDto,
} from "../common/dto";
import { toAdminRequestSummary, toObjectionSummary } from "../common/serializers";
import { AuthGuard } from "../auth/auth.guard";
import { OriginGuard } from "../auth/origin.guard";
import { ReportingService } from "./reporting.service";

@Controller("api/admin/dashboard")
@UseGuards(AuthGuard, OriginGuard)
export class AdminDashboardController {
  constructor(private readonly reporting: ReportingService) {}

  @Get("summary")
  summary() {
    return this.reporting.dashboardSummary();
  }

  @Get("activity")
  activity(@Query() query: DashboardActivityQueryDto) {
    return this.reporting.activity(query.days);
  }

  @Get("performance")
  performance(@Query() query: DashboardPerformanceQueryDto) {
    return this.reporting.dashboardPerformance(query.days);
  }

  @Get("recent")
  async recent(@Query() query: RecentQueryDto) {
    const requests = await this.reporting.recentRequests(query.limit);
    return requests.map(toAdminRequestSummary);
  }

  @Get("recent-objections")
  async recentObjections(@Query() query: RecentQueryDto) {
    const objections = await this.reporting.recentObjections(query.limit);
    return objections.map(toObjectionSummary);
  }
}
