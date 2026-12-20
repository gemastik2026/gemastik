import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { z } from "zod";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { hmacBinding, readCookie } from "./binding";
import { FormDraftsService } from "./agent/form-drafts.service";

const fieldChangeSchema = z
  .object({
    fieldKey: z.string().min(1).max(200),
    value: z.union([z.string().max(20_000), z.number(), z.boolean(), z.null()]),
  })
  .strict();

const documentChangeSchema = z
  .object({
    fieldKey: z.string().min(1).max(80),
    attachmentId: z.uuid().nullable(),
  })
  .strict();

const patchSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    changeId: z.string().min(1).max(120),
    changes: z.array(fieldChangeSchema).max(50).default([]),
    documents: z.array(documentChangeSchema).max(20).default([]),
  })
  .strict();

const submitSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
  })
  .strict();

const documentConsentSchema = z
  .object({
    purpose: z.string().trim().min(5).max(500),
  })
  .strict();

@Controller("gov-agent/conversations/:conversationId/drafts")
export class FormDraftsController {
  private readonly config: AppConfig;

  constructor(
    private readonly drafts: FormDraftsService,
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
  @HttpCode(200)
  async open(@Param("conversationId") conversationId: string, @Req() request: Request) {
    return this.drafts.open({ conversationId, bindingHash: this.binding(request) });
  }

  @Public()
  @Get(":draftId/app")
  async app(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const resource = await this.drafts.appResource({
      conversationId,
      draftId,
      bindingHash: this.binding(request),
    });
    response.status(200);
    response.setHeader("Content-Type", resource.mimeType);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader(
      "Content-Security-Policy",
      [
        "sandbox allow-scripts",
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        "script-src 'unsafe-inline'",
        "img-src data:",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join("; "),
    );
    response.send(resource.html);
  }

  @Public()
  @Get(":draftId")
  async get(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Req() request: Request,
  ) {
    return this.drafts.get({
      conversationId,
      draftId,
      bindingHash: this.binding(request),
    });
  }

  @Public()
  @Patch(":draftId")
  @HttpCode(200)
  async patch(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_REQUEST", parsed.error.issues);
    }
    response.setHeader("Cache-Control", "private, no-store");
    return this.drafts.patch({
      conversationId,
      draftId,
      bindingHash: this.binding(request),
      ...requiredValue(parsed.data),
    });
  }

  @Public()
  @Post(":draftId/submit")
  @HttpCode(200)
  async submit(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const parsed = submitSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", parsed.error.issues);
    return this.drafts.submit({
      conversationId,
      draftId,
      bindingHash: this.binding(request),
      baseRevision: parsed.data.baseRevision,
    });
  }

  @Public()
  @Post(":draftId/documents/:fieldKey/consent")
  @HttpCode(200)
  async consentDocument(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Param("fieldKey") fieldKey: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const parsed = documentConsentSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_REQUEST", parsed.error.issues);
    }
    return this.drafts.consentDocument({
      conversationId,
      draftId,
      fieldKey,
      bindingHash: this.binding(request),
      purpose: parsed.data.purpose,
    });
  }

  @Public()
  @Post(":draftId/documents/:fieldKey/read")
  @HttpCode(200)
  async readDocument(
    @Param("conversationId") conversationId: string,
    @Param("draftId") draftId: string,
    @Param("fieldKey") fieldKey: string,
    @Req() request: Request,
  ) {
    return this.drafts.readDocument({
      conversationId,
      draftId,
      fieldKey,
      bindingHash: this.binding(request),
    });
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
