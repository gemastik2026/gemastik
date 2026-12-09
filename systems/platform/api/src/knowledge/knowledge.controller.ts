import {
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin } from "../common/access";
import { idempotencyKey } from "../common/idempotency";
import { AppError } from "../common/errors";
import {
  KnowledgeService,
  type KnowledgeCollectionQuery,
} from "./knowledge.service";

@Controller("workspaces/:slug/knowledge")
export class WorkspaceKnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  async list(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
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
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return {
      items: await this.knowledge.intakeQueue({
        actorId: user.userId,
        portal: "workspace",
        institutionId: membership.institutionId,
        institutionSlug: slug,
      }),
    };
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
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.filename}"`,
    );
    response.send(result.bytes);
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
    return {
      items: await this.knowledge.intakeQueue(
        {
          actorId: user,
          portal: "platform",
          institutionId: null,
          institutionSlug: null,
        },
        query.owner,
      ),
    };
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
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.filename}"`,
    );
    response.send(result.bytes);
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

function requirePlatformAdminActor(
  actor: RequestActor | undefined,
): string {
  if (!actor || actor.kind !== "user" || actor.globalRole !== "platform_admin") {
    throw new AppError(403, "PLATFORM_ADMIN_REQUIRED");
  }
  return actor.userId;
}
