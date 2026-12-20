import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { memoryStorage } from "multer";
import {
  AdminRequestListQueryDto,
  InformationRequestDraftDto,
  PublicArchiveQueryDto,
  RejectRequestDto,
  StatusLookupDto,
} from "../common/dto";
import { PpidHttpError } from "../common/errors";
import {
  toAdminRequestDetail,
  toAdminRequestSummary,
  toPublicArchiveItem,
  toSubmissionRead,
} from "../common/serializers";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { OriginGuard } from "../auth/origin.guard";
import type { ValidatedUpload } from "../uploads/upload-policies";
import { KTP_POLICY, RESULT_POLICY, TOR_POLICY, validateUpload } from "../uploads/upload-policies";
import { UploadsService } from "../uploads/uploads.service";
import type { UserEntity } from "../users/user.entity";
import { InformationRequestsService } from "./information-requests.service";
import { ReportingService } from "../reporting/reporting.service";

type PublicFiles = {
  ktp?: Express.Multer.File[] | undefined;
  tor?: Express.Multer.File[] | undefined;
};

@Controller("api/public")
export class PublicInformationRequestsController {
  constructor(
    private readonly requests: InformationRequestsService,
    private readonly reporting: ReportingService,
    private readonly uploads: UploadsService,
  ) {}

  @Post("permohonan")
  @HttpCode(201)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "ktp", maxCount: 1 },
        { name: "tor", maxCount: 1 },
      ],
      { storage: memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } },
    ),
  )
  async submit(
    @Body() body: InformationRequestDraftDto,
    @UploadedFiles() files: PublicFiles | undefined,
  ) {
    const validation = this.requests.validate(body);
    if (!validation.valid) {
      throw new PpidHttpError(422, `Kolom tidak valid: ${validation.missing_fields.join(", ")}`);
    }

    const ktp = validateUpload(files?.ktp?.[0], KTP_POLICY, "KTP");
    const torFile = files?.tor?.[0];
    const tor = torFile ? validateUpload(torFile, TOR_POLICY, "ToR") : null;

    const result = await this.requests.create({
      draft: body,
      source: "public_portal",
      ktp_upload: ktp,
      tor_upload: tor,
    });
    return toSubmissionRead(result);
  }

  @Post("permohonan/status")
  @HttpCode(200)
  async status(@Body() body: StatusLookupDto) {
    const results = await this.requests.lookup({
      ticket_number: body.ticket_number,
      nik: body.nik,
    });
    if (results.length === 0) {
      throw new PpidHttpError(404, "Permohonan tidak ditemukan");
    }
    return results[0];
  }

  @Post("permohonan/hasil/:berkas_id/download")
  @HttpCode(200)
  async downloadResult(
    @Param("berkas_id") rawBerkasId: string,
    @Body() body: StatusLookupDto,
    @Res() response: Response,
  ) {
    const berkasId = parseIntegerId(rawBerkasId, "Berkas tidak ditemukan");

    const request = await this.requests.findByTicket(body.ticket_number);
    if (!request || request.nik !== body.nik) {
      throw new PpidHttpError(404, "Berkas tidak ditemukan");
    }
    const file = request.berkas.find((item) => item.id === berkasId);
    if (!file || file.jenis_berkas !== "result" || request.status !== "approved") {
      throw new PpidHttpError(404, "Berkas tidak ditemukan");
    }

    const physical = await this.uploads.openStoredFile(file.storage_path);
    this.uploads.sendFile(response, physical, file.nama_file_asli, file.tipe_mime);
  }

  @Get("data-permohonan")
  async archive(@Query() query: PublicArchiveQueryDto) {
    const result = await this.reporting.publicArchive({
      page: query.page,
      pageSize: query.page_size,
      search: query.search,
      decision: query.decision,
      year: query.year,
    });
    return {
      items: result.items.map(toPublicArchiveItem),
      total: result.total,
      page: result.page,
      page_size: result.page_size,
      years: result.years,
    };
  }
}

@Controller("api/admin")
@UseGuards(AuthGuard, OriginGuard)
export class AdminInformationRequestsController {
  constructor(
    private readonly requests: InformationRequestsService,
    private readonly uploads: UploadsService,
  ) {}

  @Get("permohonan")
  async list(@Query() query: AdminRequestListQueryDto) {
    const selectedStatus = query.status ?? query.status_filter ?? "pending";
    const result = await this.requests.list({
      status: selectedStatus,
      page: query.page,
      pageSize: query.page_size,
      search: query.search,
      sort: query.sort,
    });
    return {
      items: result.items.map(toAdminRequestSummary),
      total: result.total,
      page: query.page,
      page_size: query.page_size,
      server_now: new Date(),
    };
  }

  @Get("permohonan/:request_id")
  async detail(@Param("request_id") rawId: string) {
    const request = await this.requests.getDetail(
      parseIntegerId(rawId, "Permohonan tidak ditemukan"),
    );
    return { ...toAdminRequestDetail(request), server_now: new Date() };
  }

  @Post("permohonan/:request_id/start")
  @HttpCode(200)
  async start(@Param("request_id") rawId: string, @CurrentUser() user: UserEntity) {
    const requestId = parseIntegerId(rawId, "Permohonan tidak ditemukan");
    const updated = await this.requests.start(requestId, user.id);
    return { ...toAdminRequestDetail(updated), server_now: new Date() };
  }

  @Post("permohonan/:request_id/approve")
  @HttpCode(200)
  @UseInterceptors(
    FileFieldsInterceptor([{ name: "result", maxCount: 1 }], {
      storage: memoryStorage(),
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  async approve(
    @Param("request_id") rawId: string,
    @Body("admin_response") adminResponse: string | undefined,
    @UploadedFiles() files: { result?: Express.Multer.File[] | undefined } | undefined,
    @CurrentUser() user: UserEntity,
  ) {
    const requestId = parseIntegerId(rawId, "Permohonan tidak ditemukan");
    const resultFile = files?.result?.[0];
    let result: ValidatedUpload | null = null;
    if (resultFile) {
      result = validateUpload(resultFile, RESULT_POLICY, "hasil");
    }

    const updated = await this.requests.approve(requestId, {
      admin_response: adminResponse,
      result_upload: result,
      processed_by_user_id: user.id,
    });
    return { ...toAdminRequestDetail(updated), server_now: new Date() };
  }

  @Post("permohonan/:request_id/reject")
  @HttpCode(200)
  async reject(
    @Param("request_id") rawId: string,
    @Body() body: RejectRequestDto,
    @CurrentUser() user: UserEntity,
  ) {
    const requestId = parseIntegerId(rawId, "Permohonan tidak ditemukan");
    const reason = body.rejection_reason.trim();
    if (!reason) throw new PpidHttpError(422, "Alasan penolakan wajib diisi");
    const updated = await this.requests.reject(requestId, reason, user.id);
    return { ...toAdminRequestDetail(updated), server_now: new Date() };
  }

  @Get("berkas/:berkas_id/download")
  async download(@Param("berkas_id") rawId: string, @Res() response: Response) {
    const fileId = parseIntegerId(rawId, "Berkas tidak ditemukan");
    const file = await this.requests.getDocument(fileId);
    if (!file) throw new PpidHttpError(404, "Berkas tidak ditemukan");
    const physical = await this.uploads.openStoredFile(file.storage_path);
    this.uploads.sendFile(response, physical, file.nama_file_asli, file.tipe_mime);
  }
}

export function parseIntegerId(value: string, detail: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new PpidHttpError(404, detail);
  return parsed;
}
