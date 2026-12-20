import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import { plainToInstance } from "class-transformer";
import { validateSync, type ValidationError } from "class-validator";
import type { Request, Response } from "express";
import { memoryStorage } from "multer";
import { InformationRequestDraftDto, ObjectionDraftDto } from "../common/dto";
import { PpidHttpError } from "../common/errors";
import { torRequiredForPurpose } from "../information-requests/information-request-policy";
import {
  OBJECTION_KTP_POLICY,
  OBJECTION_SUPPORTING_POLICY,
  KTP_POLICY,
  TOR_POLICY,
  validateUpload,
  type ValidatedUpload,
} from "../uploads/upload-policies";
import { IntegrationAuthGuard, IntegrationRateLimitGuard } from "./integration.guards";
import {
  IntegrationLookupDto,
  IntegrationPublicInformationSearchDto,
  IntegrationReconcileDto,
} from "./integration.dto";
import { IntegrationService } from "./integration.service";

type UploadedFields = {
  ktp?: Express.Multer.File[] | undefined;
  tor?: Express.Multer.File[] | undefined;
  dokumen_pendukung?: Express.Multer.File[] | undefined;
  file_pendukung?: Express.Multer.File[] | undefined;
};

function flattenValidationErrors(errors: ValidationError[], parent = ""): string[] {
  const messages: string[] = [];
  for (const error of errors) {
    const path = parent ? `${parent}.${error.property}` : error.property;
    messages.push(
      ...Object.values(error.constraints ?? {}).map((message) => `${path}: ${message}`),
    );
    if (error.children?.length) {
      messages.push(...flattenValidationErrors(error.children, path));
    }
  }
  return messages;
}

function validateDto<T extends object>(type: new () => T, value: unknown): T {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PpidHttpError(422, "Request body must be an object");
  }
  const instance = plainToInstance(type, value);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  if (errors.length > 0) {
    throw new PpidHttpError(422, flattenValidationErrors(errors).join("; "));
  }
  return instance;
}

@Controller("integration/v1")
@UseGuards(IntegrationAuthGuard, IntegrationRateLimitGuard)
export class IntegrationController {
  constructor(private readonly integration: IntegrationService) {}

  @Post("information-requests/validate")
  @HttpCode(200)
  validateInformationRequest(@Body() draft: InformationRequestDraftDto) {
    return {
      ...this.integration.validateInformationRequest(draft),
      required_documents: torRequiredForPurpose(draft.tujuan_penggunaan) ? ["tor"] : [],
    };
  }

  @Post("objections/validate")
  @HttpCode(200)
  validateObjection(@Body() draft: ObjectionDraftDto) {
    return this.integration.validateObjection(draft);
  }

  @Post("information-requests/lookup")
  @HttpCode(200)
  lookup(@Body() payload: IntegrationLookupDto) {
    return this.integration.lookup(payload);
  }

  @Post("information-requests")
  @HttpCode(201)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "ktp", maxCount: 1 },
        { name: "tor", maxCount: 1 },
        { name: "dokumen_pendukung", maxCount: 1 },
        { name: "file_pendukung", maxCount: 1 },
      ],
      { storage: memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } },
    ),
  )
  async createInformationRequest(
    @Req() request: Request,
    @Body() rawBody: Record<string, unknown> | undefined,
    @UploadedFiles() files: UploadedFields | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = rawBody ?? {};
    const key = this.integration.assertIdempotencyKey(idempotencyKey);
    const multipart = (request.headers["content-type"] ?? "").includes("multipart/form-data");

    let draft: InformationRequestDraftDto;
    let ktp: ValidatedUpload | null = null;
    let tor: ValidatedUpload | null = null;

    if (multipart) {
      const draftText = body["draft"];
      if (typeof draftText !== "string" || draftText.length === 0) {
        throw new PpidHttpError(422, "Draft field required for multipart");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(draftText);
      } catch {
        throw new PpidHttpError(422, "Draft must be valid JSON");
      }
      draft = validateDto(InformationRequestDraftDto, parsed);
      const ktpFile = files?.ktp?.[0];
      if (!ktpFile) throw new PpidHttpError(422, "KTP file is required");
      ktp = validateUpload(ktpFile, KTP_POLICY, "KTP");
      const torFile = files.tor?.[0];
      tor = torFile ? validateUpload(torFile, TOR_POLICY, "TOR") : null;
    } else {
      draft = validateDto(InformationRequestDraftDto, body);
    }

    const validation = this.integration.validateInformationRequest(draft);
    if (!validation.valid) throw new PpidHttpError(422, validation);

    const result = await this.integration.createInformationRequest({
      draft,
      ktp,
      tor,
      idempotencyKey: key,
    });
    if (result.status === "duplicate") response.status(200);
    return result;
  }

  @Post("objections")
  @HttpCode(201)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "ktp", maxCount: 1 },
        { name: "dokumen_pendukung", maxCount: 1 },
        { name: "file_pendukung", maxCount: 1 },
      ],
      { storage: memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } },
    ),
  )
  async createObjection(
    @Req() request: Request,
    @Body() rawBody: Record<string, unknown> | undefined,
    @UploadedFiles() files: UploadedFields | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = rawBody ?? {};
    const key = this.integration.assertIdempotencyKey(idempotencyKey);
    const multipart = (request.headers["content-type"] ?? "").includes("multipart/form-data");

    let draft: ObjectionDraftDto;
    let ktp: ValidatedUpload | null = null;
    let supporting: ValidatedUpload | null = null;

    if (multipart) {
      const draftText = body["draft"];
      if (typeof draftText !== "string" || draftText.length === 0) {
        throw new PpidHttpError(422, "Draft field required for multipart");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(draftText);
      } catch {
        throw new PpidHttpError(422, "Draft must be valid JSON");
      }
      draft = validateDto(ObjectionDraftDto, parsed);

      const canonical = files?.dokumen_pendukung?.[0];
      const legacy = files?.file_pendukung?.[0];
      if (canonical && legacy) {
        throw new PpidHttpError(
          422,
          "Gunakan salah satu field dokumen_pendukung atau file_pendukung",
        );
      }
      if (body["ktp"] !== undefined && !files?.ktp?.[0]) {
        throw new PpidHttpError(422, "Field KTP harus berupa berkas");
      }
      if (
        (body["dokumen_pendukung"] !== undefined || body["file_pendukung"] !== undefined) &&
        !canonical &&
        !legacy
      ) {
        throw new PpidHttpError(422, "Field dokumen_pendukung harus berupa berkas");
      }

      const ktpFile = files?.ktp?.[0];
      ktp = ktpFile ? validateUpload(ktpFile, OBJECTION_KTP_POLICY, "KTP") : null;
      const supportingFile = canonical ?? legacy;
      supporting = supportingFile
        ? validateUpload(supportingFile, OBJECTION_SUPPORTING_POLICY, "dokumen pendukung")
        : null;
    } else {
      try {
        draft = validateDto(ObjectionDraftDto, body);
      } catch {
        throw new PpidHttpError(422, "Invalid objection draft");
      }
    }

    const result = await this.integration.createObjection({
      draft,
      ktp,
      supporting,
      idempotencyKey: key,
    });
    if (result.status === "duplicate") response.status(200);
    return result;
  }

  @Post("public-information/search")
  @HttpCode(200)
  search(@Body() payload: IntegrationPublicInformationSearchDto) {
    return this.integration.searchPublicInformation(payload);
  }

  @Post("statistics")
  @HttpCode(200)
  statistics(@Body() body: unknown) {
    const value = body ?? {};
    if (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0) {
      throw new PpidHttpError(422, "Unexpected input");
    }
    return this.integration.statistics();
  }

  @Post("information-requests/reconcile")
  @HttpCode(200)
  reconcile(@Body() payload: IntegrationReconcileDto) {
    return this.integration.reconcile(payload);
  }
}
