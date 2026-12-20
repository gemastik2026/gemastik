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
  AdminObjectionListQueryDto,
  ObjectionDraftDto,
  PublicObjectionSubmissionDto,
  RespondObjectionDto,
} from "../common/dto";
import { PpidHttpError } from "../common/errors";
import {
  toObjectionDetail,
  toObjectionSubmissionRead,
  toObjectionSummary,
} from "../common/serializers";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { OriginGuard } from "../auth/origin.guard";
import { OBJECTION_KTP_POLICY, OBJECTION_POLICY, validateUpload } from "../uploads/upload-policies";
import { UploadsService } from "../uploads/uploads.service";
import type { UserEntity } from "../users/user.entity";
import { ObjectionsService } from "./objections.service";
import { parseIntegerId } from "../information-requests/information-requests.controllers";

type PublicObjectionFiles = {
  file_pendukung?: Express.Multer.File[] | undefined;
  file_ktp?: Express.Multer.File[] | undefined;
};

@Controller("api/public")
export class PublicObjectionsController {
  constructor(
    private readonly objections: ObjectionsService,
    private readonly uploads: UploadsService,
  ) {}

  @Post("keberatan")
  @HttpCode(201)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "file_pendukung", maxCount: 1 },
        { name: "file_ktp", maxCount: 1 },
      ],
      { storage: memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } },
    ),
  )
  async submit(
    @Body() body: PublicObjectionSubmissionDto,
    @UploadedFiles() files: PublicObjectionFiles | undefined,
  ) {
    if (!body.pernyataan_disetujui) {
      throw new PpidHttpError(422, "Pernyataan wajib disetujui");
    }

    const supportingFile = files?.file_pendukung?.[0];
    const ktpFile = files?.file_ktp?.[0];
    const supporting = supportingFile
      ? validateUpload(supportingFile, OBJECTION_POLICY, "pendukung")
      : null;
    const ktp = ktpFile ? validateUpload(ktpFile, OBJECTION_KTP_POLICY, "KTP") : null;

    const draft: ObjectionDraftDto = {
      nomor_permohonan: body.nomor_permohonan,
      nama_lengkap: body.nama_lengkap,
      email: body.email,
      alamat: body.alamat,
      no_telpon: body.no_telpon,
      jenis_keberatan: body.jenis_keberatan,
      alasan_keberatan: body.alasan_keberatan,
      kasus_posisi: body.kasus_posisi,
    };
    const objection = await this.objections.create({
      draft,
      ktp_upload: ktp,
      supporting_upload: supporting,
    });
    return toObjectionSubmissionRead(objection);
  }
}

@Controller("api/admin")
@UseGuards(AuthGuard, OriginGuard)
export class AdminObjectionsController {
  constructor(
    private readonly objections: ObjectionsService,
    private readonly uploads: UploadsService,
  ) {}

  @Get("keberatan")
  async list(@Query() query: AdminObjectionListQueryDto) {
    const result = await this.objections.list({
      status: query.status,
      page: query.page,
      pageSize: query.page_size,
      search: query.search,
      sort: query.sort,
    });
    return {
      items: result.items.map(toObjectionSummary),
      total: result.total,
      page: query.page,
      page_size: query.page_size,
      server_now: new Date(),
    };
  }

  @Get("keberatan/:objection_id")
  async detail(@Param("objection_id") rawId: string) {
    const objection = await this.objections.getDetail(
      parseIntegerId(rawId, "Keberatan tidak ditemukan"),
    );
    return { ...toObjectionDetail(objection), server_now: new Date() };
  }

  @Post("keberatan/:objection_id/start")
  @HttpCode(200)
  async start(@Param("objection_id") rawId: string, @CurrentUser() user: UserEntity) {
    const objectionId = parseIntegerId(rawId, "Keberatan tidak ditemukan");
    const objection = await this.objections.start(objectionId, user.id);
    return { ...toObjectionDetail(objection), server_now: new Date() };
  }

  @Post("keberatan/:objection_id/respond")
  @HttpCode(200)
  async respond(
    @Param("objection_id") rawId: string,
    @Body() body: RespondObjectionDto,
    @CurrentUser() user: UserEntity,
  ) {
    const objectionId = parseIntegerId(rawId, "Keberatan tidak ditemukan");
    const responseText = body.admin_response.trim();
    if (!responseText) throw new PpidHttpError(422, "Tanggapan admin wajib diisi");
    const objection = await this.objections.respond(objectionId, responseText, user.id);
    return { ...toObjectionDetail(objection), server_now: new Date() };
  }

  @Get("keberatan/:objection_id/berkas/download")
  async download(
    @Param("objection_id") rawId: string,
    @Query("jenis_berkas") jenisBerkas = "dokumen_pendukung",
    @Res() response: Response,
  ) {
    const objectionId = parseIntegerId(rawId, "Keberatan tidak ditemukan");
    if (!["ktp", "dokumen_pendukung"].includes(jenisBerkas)) {
      throw new PpidHttpError(422, "Jenis berkas tidak valid");
    }
    const objection = await this.objections.getDetail(objectionId);
    const file = objection.berkas_items.find((item) => item.jenis_berkas === jenisBerkas);
    if (!file) throw new PpidHttpError(404, "Berkas tidak ditemukan");
    const physical = await this.uploads.openStoredFile(file.storage_path);
    this.uploads.sendFile(response, physical, file.nama_file_asli, file.tipe_mime);
  }
}
