import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from "class-validator";
import { Type } from "class-transformer";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { hmacBinding, readCookie } from "../conversations/binding";
import { MAX_ATTACHMENT_FILE_BYTES } from "./inspection";
import { AttachmentsService } from "./attachments.service";

function readUploadBytes(request: Request, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = request.header("content-length");
  if (contentLengthHeader !== undefined) {
    if (!/^[0-9]+$/.test(contentLengthHeader)) {
      return Promise.reject(new AppError(400, "INVALID_CONTENT_LENGTH"));
    }
    if (Number(contentLengthHeader) > maxBytes) {
      return Promise.reject(new AppError(413, "FILE_TOO_LARGE"));
    }
  }
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      request.resume();
      reject(error);
    };
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buffer.byteLength;
      if (total > maxBytes) {
        fail(new AppError(413, "FILE_TOO_LARGE"));
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on("error", () => {
      fail(new AppError(400, "UPLOAD_INTERRUPTED"));
    });
  });
}

function contentDisposition(displayName: string): string {
  const fallback = displayName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\\r\n;]/g, "_")
    .slice(0, 180);
  return `attachment; filename="${fallback || "lampiran"}"; filename*=UTF-8''${encodeURIComponent(displayName)}`;
}

class CreateUploadIntentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(260)
  displayName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(127)
  declaredMime!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  declaredBytes!: number;

  @IsString()
  @MinLength(1)
  idempotencyKey!: string;

  @IsOptional()
  @IsIn(["chat", "form_requirement"])
  purpose?: "chat" | "form_requirement" | undefined;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  formFieldKey?: string | undefined;
}

class FinalizeUploadDto {
  @IsString()
  @MinLength(1)
  idempotencyKey!: string;
}

@Controller("gov-agent/conversations/:conversationId/attachments")
export class AttachmentsController {
  private readonly config: AppConfig;

  constructor(
    private readonly attachments: AttachmentsService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private binding(request: Request): string {
    const token = readCookie(request.header("cookie"), this.config.CITIZEN_COOKIE_NAME);
    if (!token) throw new AppError(401, "UNAUTHORIZED");
    return hmacBinding(token, this.config.GOV_AGENT_COOKIE_HASH_KEY);
  }

  @Public()
  @Post()
  @HttpCode(201)
  async create(
    @Param("conversationId") conversationId: string,
    @Body() body: CreateUploadIntentDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.attachments.createUploadIntent({
      conversationId,
      bindingHash: this.binding(request),
      displayName: body.displayName,
      declaredMime: body.declaredMime,
      declaredBytes: body.declaredBytes,
      idempotencyKey: body.idempotencyKey,
      purpose: body.purpose,
      formFieldKey: body.formFieldKey ?? null,
    });
    response.setHeader("Cache-Control", "private, no-store");
    return result;
  }

  @Public()
  @Put(":attachmentId/content")
  @HttpCode(200)
  async uploadContent(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ status: string }> {
    const bindingHash = this.binding(request);
    const contentType = request.header("content-type");
    if (
      contentType &&
      !contentType.toLowerCase().startsWith("application/octet-stream") &&
      !contentType.toLowerCase().startsWith("application/pdf") &&
      !contentType.toLowerCase().startsWith("image/") &&
      !contentType.toLowerCase().startsWith("text/") &&
      !contentType.toLowerCase().startsWith("application/vnd.openxmlformats-officedocument.")
    ) {
      throw new AppError(415, "CONTENT_TYPE_MISMATCH");
    }
    const bytes = await readUploadBytes(request, MAX_ATTACHMENT_FILE_BYTES);
    await this.attachments.uploadContent({
      conversationId,
      attachmentId,
      bindingHash,
      body: bytes,
      contentType,
    });
    response.setHeader("Cache-Control", "private, no-store");
    return { status: "uploaded" };
  }

  @Public()
  @Get(":attachmentId/content")
  async downloadContent(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.attachments.downloadContent({
      conversationId,
      attachmentId,
      bindingHash: this.binding(request),
    });
    response.setHeader("Content-Type", file.contentType);
    response.setHeader("Content-Length", String(file.bytes.byteLength));
    response.setHeader("Content-Disposition", contentDisposition(file.displayName));
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.status(200);
    response.end(file.bytes);
  }

  @Public()
  @Get(":attachmentId")
  async status(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Req() request: Request,
  ) {
    return this.attachments.status({
      conversationId,
      attachmentId,
      bindingHash: this.binding(request),
    });
  }

  @Public()
  @Post(":attachmentId/finalize")
  @HttpCode(200)
  async finalize(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Body() body: FinalizeUploadDto,
    @Req() request: Request,
  ) {
    await this.attachments.finalizeUpload({
      conversationId,
      attachmentId,
      bindingHash: this.binding(request),
      idempotencyKey: body.idempotencyKey,
    });
    return { status: "ok" };
  }

  @Public()
  @Post(":attachmentId/retry")
  @HttpCode(200)
  async retry(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Req() request: Request,
  ) {
    await this.attachments.retryProcessing({
      conversationId,
      attachmentId,
      bindingHash: this.binding(request),
    });
    return { status: "ok" };
  }

  @Public()
  @Delete(":attachmentId")
  @HttpCode(204)
  async remove(
    @Param("conversationId") conversationId: string,
    @Param("attachmentId") attachmentId: string,
    @Req() request: Request,
  ): Promise<void> {
    await this.attachments.deleteAttachment({
      conversationId,
      attachmentId,
      bindingHash: this.binding(request),
    });
  }
}
