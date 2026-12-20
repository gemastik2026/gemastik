import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { Transform, type TransformFnParams } from "class-transformer";
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import type { Request, Response } from "express";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requirePlatformAdmin } from "../common/access";
import { idempotencyKey } from "../common/idempotency";
import { AppError } from "../common/errors";
import {
  KnowledgeService,
  MAX_KNOWLEDGE_FILES,
  MAX_KNOWLEDGE_FILE_BYTES,
  type KnowledgeCollectionQuery,
  type UploadedKnowledgeFile,
} from "./knowledge.service";

const knowledgeUploadInterceptor = FilesInterceptor("files", MAX_KNOWLEDGE_FILES, {
  limits: {
    files: MAX_KNOWLEDGE_FILES,
    fileSize: MAX_KNOWLEDGE_FILE_BYTES,
  },
});

class KnowledgeUploadDto {
  @IsOptional()
  @IsString()
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === "string" ? value.trim() : value,
  )
  @MaxLength(200)
  title?: string | undefined;

  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  text?: string | undefined;

  @IsOptional()
  @IsUUID()
  institutionId?: string | undefined;
}

@Controller("workspaces/:slug/knowledge")
export class WorkspaceKnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  async list(@Param("slug") slug: string, @CurrentActor() actor: RequestActor | undefined) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return {
      sources: await this.knowledge.listSources({
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      }),
    };
  }

  @Post()
  @UseInterceptors(knowledgeUploadInterceptor)
  async upload(
    @Param("slug") slug: string,
    @UploadedFiles() files: UploadedKnowledgeFile[],
    @Body() body: KnowledgeUploadDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.upload(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      { title: body.title, text: body.text, files },
    );
  }

  @Get("collection")
  async collection(
    @Param("slug") slug: string,
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.collection(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      query,
    );
  }

  @Get("status-counts")
  async statusCounts(
    @Param("slug") slug: string,
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return {
      counts: await this.knowledge.statusCounts(
        {
          actorId: user.userId,
          portal: "workspace",
          institutionId: membership.institutionId,
          institutionSlug: slug,
        },
        query,
      ),
    };
  }

  @Get("intake")
  async intake(
    @Param("slug") slug: string,
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.intakeQueue(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      query,
    );
  }

  @Get("batches/:batchId")
  async batch(
    @Param("slug") slug: string,
    @Param("batchId", ParseUUIDPipe) batchId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.batchDetail(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      batchId,
    );
  }

  @Get(":sourceId")
  async detail(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.detail(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      sourceId,
    );
  }

  @Get(":sourceId/parse")
  async parse(
    @Param("slug") slug: string,
    @Param("sourceId", ParseUUIDPipe) sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.parsePreview(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      sourceId,
    );
  }

  @Get(":sourceId/original")
  async original(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const result = await this.knowledge.original(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      sourceId,
    );
    response.setHeader("Content-Type", result.mimeType);
    response.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    response.send(result.bytes);
  }

  @Post(":sourceId/draft/save")
  @HttpCode(200)
  async saveDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const input = body as {
      draftId?: string | undefined;
      markdown?: string | undefined;
      expectedVersion?: number | undefined;
    };
    if (
      typeof input.draftId !== "string" ||
      typeof input.markdown !== "string" ||
      !Number.isSafeInteger(input.expectedVersion)
    ) {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.saveDraft(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      {
        sourceId,
        draftId: input.draftId,
        markdown: input.markdown,
        expectedVersion: input.expectedVersion as number,
      },
    );
  }

  @Post(":sourceId/draft/reset")
  @HttpCode(200)
  async resetDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const { draftId } = body as { draftId?: string | undefined };
    if (typeof draftId !== "string") throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    const scope = {
      actorId: user.userId,
      portal: "workspace" as const,
      institutionId: membership.institutionId,
      institutionSlug: slug,
    };
    await this.knowledge.resetDraft(scope, { sourceId, draftId });
    const detail = await this.knowledge.parsePreview(scope, sourceId);
    return { markdown: detail.markdown, version: detail.version };
  }

  @Post(":sourceId/draft/reject")
  @HttpCode(200)
  async rejectDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const { draftId } = body as { draftId?: string | undefined };
    if (typeof draftId !== "string") throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    await this.knowledge.rejectDraft(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      { sourceId, draftId },
    );
    return { ok: true };
  }

  @Post(":sourceId/draft/approve")
  @HttpCode(200)
  async approveDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const input = body as {
      draftId?: string | undefined;
      markdown?: string | undefined;
      expectedVersion?: number | undefined;
    };
    if (
      typeof input.draftId !== "string" ||
      typeof input.markdown !== "string" ||
      !Number.isSafeInteger(input.expectedVersion)
    ) {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.approveDraft(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      {
        sourceId,
        draftId: input.draftId,
        markdown: input.markdown,
        expectedVersion: input.expectedVersion as number,
      },
    );
  }

  @Post(":sourceId/draft/reparse")
  @HttpCode(200)
  async reparseDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const { contentChecksum } = body as { contentChecksum?: string | undefined };
    if (typeof contentChecksum !== "string") {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.reparseSource(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      { sourceId, contentChecksum },
    );
  }

  @Post(":sourceId/draft/retry")
  @HttpCode(200)
  async retryDraft(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.retryParse(
      {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      { sourceId },
    );
  }

  @Post(":sourceId/publish")
  @HttpCode(200)
  async publish(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.publish({
      scope: {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      sourceId,
      idempotencyKey: idempotencyKey(request),
    });
  }

  @Post(":sourceId/unpublish")
  @HttpCode(200)
  async unpublish(
    @Param("slug") slug: string,
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.knowledge.unpublish({
      scope: {
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      },
      sourceId,
      idempotencyKey: idempotencyKey(request),
    });
  }
}

@Controller("platform/knowledge")
export class PlatformKnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  async list(@CurrentActor() actor: RequestActor | undefined) {
    const user = requirePlatformAdminActor(actor);
    return {
      sources: await this.knowledge.listSources({
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      }),
    };
  }

  @Post()
  @UseInterceptors(knowledgeUploadInterceptor)
  async upload(
    @UploadedFiles() files: UploadedKnowledgeFile[],
    @Body() body: KnowledgeUploadDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdmin(actor);
    const target = await this.knowledge.resolveInstitution(body.institutionId);
    return this.knowledge.upload(
      {
        actorId: user.userId,
        portal: "platform",
        institutionId: target.institutionId,
        institutionSlug: target.institutionSlug,
      },
      { title: body.title, text: body.text, files },
    );
  }

  @Get("collection")
  async collection(
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.collection(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      query,
    );
  }

  @Get("status-counts")
  async statusCounts(
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return {
      counts: await this.knowledge.statusCounts(
        {
          actorId: user,
          portal: "platform",
          institutionId: null,
          institutionSlug: null,
        },
        query,
      ),
    };
  }

  @Get("intake")
  async intake(
    @Query() query: KnowledgeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.intakeQueue(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      query,
    );
  }

  @Get("batches/:batchId")
  async batch(
    @Param("batchId", ParseUUIDPipe) batchId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.batchDetail(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      batchId,
    );
  }

  @Get(":sourceId")
  async detail(
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.detail(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      sourceId,
    );
  }

  @Get(":sourceId/parse")
  async parse(
    @Param("sourceId", ParseUUIDPipe) sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.parsePreview(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      sourceId,
    );
  }

  @Get(":sourceId/original")
  async original(
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const user = requirePlatformAdminActor(actor);
    const result = await this.knowledge.original(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      sourceId,
    );
    response.setHeader("Content-Type", result.mimeType);
    response.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    response.send(result.bytes);
  }

  @Post(":sourceId/draft/save")
  @HttpCode(200)
  async saveDraft(
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const input = body as {
      draftId?: string | undefined;
      markdown?: string | undefined;
      expectedVersion?: number | undefined;
    };
    if (
      typeof input.draftId !== "string" ||
      typeof input.markdown !== "string" ||
      !Number.isSafeInteger(input.expectedVersion)
    ) {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.saveDraft(
      {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      {
        sourceId,
        draftId: input.draftId,
        markdown: input.markdown,
        expectedVersion: input.expectedVersion as number,
      },
    );
  }

  @Post(":sourceId/draft/reset")
  @HttpCode(200)
  async resetDraft(
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const { draftId } = body as { draftId?: string | undefined };
    if (typeof draftId !== "string") throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    const scope = {
      actorId: user,
      portal: "platform" as const,
      institutionId: null,
      institutionSlug: null,
    };
    await this.knowledge.resetDraft(scope, { sourceId, draftId });
    const detail = await this.knowledge.parsePreview(scope, sourceId);
    return { markdown: detail.markdown, version: detail.version };
  }

  @Post(":sourceId/draft/reject")
  @HttpCode(200)
  async rejectDraft(
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const { draftId } = body as { draftId?: string | undefined };
    if (typeof draftId !== "string") throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    await this.knowledge.rejectDraft(
      { actorId: user, portal: "platform", institutionId: null, institutionSlug: null },
      { sourceId, draftId },
    );
    return { ok: true };
  }

  @Post(":sourceId/draft/approve")
  @HttpCode(200)
  async approveDraft(
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const input = body as {
      draftId?: string | undefined;
      markdown?: string | undefined;
      expectedVersion?: number | undefined;
    };
    if (
      typeof input.draftId !== "string" ||
      typeof input.markdown !== "string" ||
      !Number.isSafeInteger(input.expectedVersion)
    ) {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.approveDraft(
      { actorId: user, portal: "platform", institutionId: null, institutionSlug: null },
      {
        sourceId,
        draftId: input.draftId,
        markdown: input.markdown,
        expectedVersion: input.expectedVersion as number,
      },
    );
  }

  @Post(":sourceId/draft/reparse")
  @HttpCode(200)
  async reparseDraft(
    @Param("sourceId") sourceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const { contentChecksum } = body as { contentChecksum?: string | undefined };
    if (typeof contentChecksum !== "string") {
      throw new AppError(400, "KNOWLEDGE_DRAFT_PAYLOAD_INVALID");
    }
    return this.knowledge.reparseSource(
      { actorId: user, portal: "platform", institutionId: null, institutionSlug: null },
      { sourceId, contentChecksum },
    );
  }

  @Post(":sourceId/draft/retry")
  @HttpCode(200)
  async retryDraft(
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.retryParse(
      { actorId: user, portal: "platform", institutionId: null, institutionSlug: null },
      { sourceId },
    );
  }

  @Post(":sourceId/publish")
  @HttpCode(200)
  async publish(
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.publish({
      scope: {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      sourceId,
      idempotencyKey: idempotencyKey(request),
    });
  }

  @Post(":sourceId/unpublish")
  @HttpCode(200)
  async unpublish(
    @Param("sourceId") sourceId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.knowledge.unpublish({
      scope: {
        actorId: user,
        portal: "platform",
        institutionId: null,
        institutionSlug: null,
      },
      sourceId,
      idempotencyKey: idempotencyKey(request),
    });
  }
}

function requirePlatformAdminActor(actor: RequestActor | undefined): string {
  if (!actor || actor.kind !== "user" || actor.globalRole !== "platform_admin") {
    throw new AppError(403, "PLATFORM_ADMIN_REQUIRED");
  }
  return actor.userId;
}
