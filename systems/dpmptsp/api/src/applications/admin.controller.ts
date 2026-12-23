import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { AdminAuthGuard, currentAdmin } from "../auth/admin-auth.guard";
import { AdminDecisionDto } from "../auth/auth.dto";
import { OriginGuard } from "../auth/origin.guard";
import type { AuthenticatedRequest } from "../auth/authenticated-request";
import { AdminApplicationsQueryDto } from "./applications.dto";
import { ApplicationsService } from "./applications.service";

@Controller("api/admin")
@UseGuards(AdminAuthGuard)
export class AdminController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get("dashboard/summary")
  summary() {
    return this.applications.summary();
  }

  @Get("applications")
  list(@Query() query: AdminApplicationsQueryDto) {
    return this.applications.listAdmin(query);
  }

  @Get("applications/:ticket_number/documents/:document_id")
  async download(
    @Param("ticket_number") ticketNumber: string,
    @Param("document_id") documentId: string,
    @Res() response: Response,
  ) {
    const document = await this.applications.document(ticketNumber, documentId);
    response.setHeader("Content-Type", document.mimeType);
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${document.filename.replace(/"/g, "")}"`,
    );
    response.download(document.path, (error) => {
      if (error && !response.headersSent) response.status(404).end();
    });
  }

  @Get("applications/:ticket_number")
  detail(@Param("ticket_number") ticketNumber: string, @Req() request: AuthenticatedRequest) {
    return this.applications.detail(ticketNumber, currentAdmin(request));
  }

  @Post("applications/:ticket_number/decision")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  decide(
    @Param("ticket_number") ticketNumber: string,
    @Body() body: AdminDecisionDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.applications.decide(ticketNumber, body.status, body.reason, currentAdmin(request));
  }
}
