import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { ApplicationsService } from "./applications.service";
import { CurrentAdmin } from "../auth/current-admin.decorator";
import { OriginGuard } from "../auth/guards";
import { SessionGuard } from "../auth/session.guard";
import { AdminDecisionDto } from "../integration/integration.dto";
import type { AdminUser } from "../database/entities";

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpException("Nilai parameter tidak valid", 422);
  }
  return parsed;
}

@Controller("api/admin")
@UseGuards(SessionGuard)
export class AdminController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get("dashboard/summary")
  summary() {
    return this.applications.summary();
  }

  @Get("applications")
  list(
    @Query("status") status?: string,
    @Query("service_code") serviceCode?: string,
    @Query("search") search?: string,
    @Query("page") page?: string,
    @Query("page_size") pageSize?: string,
  ) {
    return this.applications.list({
      status,
      serviceCode,
      search,
      page: boundedInteger(page, 1, 1, Number.MAX_SAFE_INTEGER),
      pageSize: boundedInteger(pageSize, 25, 1, 50),
    });
  }

  @Get("applications/:ticketNumber")
  detail(@Param("ticketNumber") ticketNumber: string, @CurrentAdmin() admin: AdminUser) {
    return this.applications.detail(ticketNumber, admin);
  }

  @Get("applications/:ticketNumber/documents/:documentId")
  async document(
    @Param("ticketNumber") ticketNumber: string,
    @Param("documentId") documentId: string,
    @Res() response: Response,
  ) {
    const document = await this.applications.findDocument(ticketNumber, documentId);
    response.type(document.mimeType);
    response.download(document.path, document.filename);
  }

  @Post("applications/:ticketNumber/decision")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  decision(
    @Param("ticketNumber") ticketNumber: string,
    @Body() decision: AdminDecisionDto,
    @CurrentAdmin() admin: AdminUser,
  ) {
    return this.applications.decide(ticketNumber, decision, admin);
  }
}
