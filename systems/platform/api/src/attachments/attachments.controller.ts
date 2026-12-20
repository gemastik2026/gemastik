import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from "class-validator";
import { Type } from "class-transformer";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { hmacBinding, readCookie } from "../conversations/binding";
import { AttachmentsService } from "./attachments.service";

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
