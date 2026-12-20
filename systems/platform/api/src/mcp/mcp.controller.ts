import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  ParseUUIDPipe,
} from "@nestjs/common";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from "class-validator";
import { Transform, type TransformFnParams } from "class-transformer";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requirePlatformAdmin, requireWorkspace } from "../common/access";
import { AppError } from "../common/errors";
import { McpService, type McpCatalogQuery, type McpCollectionQuery } from "./mcp.service";
import { isNumberedPageQuery, parsePageWindow, type NumberedPageQuery } from "../common/pagination";

class CreateConnectionDto {
  @IsString()
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === "string" ? value.trim() : value,
  )
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsString()
  @MaxLength(2048)
  endpoint!: string;

  @IsBoolean()
  referenceAdapter = false;

  @IsIn(["none", "bearer_token"])
  authType: "none" | "bearer_token" = "none";

  @IsOptional()
  @IsString()
  @MinLength(32)
  @MaxLength(4096)
  bearerToken?: string | undefined;
}

class CreateOwnedConnectionDto extends CreateConnectionDto {
  @IsOptional()
  @IsUUID()
  institutionId?: string | undefined;

  @IsOptional()
  @IsIn(["platform", "institution"])
  ownerScope?: "platform" | "institution" | undefined;
}

class PublicationDto {
  @IsBoolean()
  published!: boolean;

  @IsOptional()
  @IsInt()
  expectedDiscoveryRevision?: number | undefined;

  @IsOptional()
  @IsInt()
  expectedPublishedRevision?: number | undefined;
}

class ToolActiveDto {
  @IsBoolean()
  isActive!: boolean;
}

class SkillActiveDto {
  @IsBoolean()
  isActive!: boolean;
}

class CallToolDto {
  @IsObject()
  arguments!: Record<string, unknown>;
}

@Controller("mcp-reference")
export class McpReferenceController {
  constructor(private readonly mcp: McpService) {}

  @Get()
  async reference(@CurrentActor() actor: RequestActor | undefined) {
    if (!actor || actor.kind !== "user") {
      throw new AppError(401, "UNAUTHENTICATED");
    }
    if (actor.disabled) throw new AppError(403, "ACCOUNT_DISABLED");
    const institutionId =
      actor.globalRole === "platform_admin"
        ? null
        : (actor.memberships.find((membership) => membership.membershipStatus === "active")
            ?.institutionId ?? null);
    return { connections: await this.mcp.reference(institutionId) };
  }
}

@Controller(["platform/mcp", "workspaces/:slug/mcp"])
export class McpManagementController {
  constructor(private readonly mcp: McpService) {}

  private scope(actor: RequestActor | undefined, slug: string | undefined) {
    if (slug === undefined) {
      return { actorId: requirePlatformAdmin(actor).userId, institutionId: null };
    }
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return { actorId: user.userId, institutionId: membership.institutionId };
  }

  @Get("collection")
  collection(
    @Param("slug") slug: string | undefined,
    @Query() query: McpCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.collection(this.scope(actor, slug).institutionId, query);
  }

  @Get("catalog")
  catalog(
    @Param("slug") slug: string | undefined,
    @Query() query: McpCatalogQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.catalog(this.scope(actor, slug).institutionId, query);
  }

  @Get("catalog/:skillId")
  catalogEntry(
    @Param("slug") slug: string | undefined,
    @Param("skillId", ParseUUIDPipe) skillId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.catalogEntry(this.scope(actor, slug).institutionId, skillId);
  }

  @Get("connections/:connectionId")
  detail(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Query() query: NumberedPageQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.detail(
      this.scope(actor, slug).institutionId,
      connectionId,
      isNumberedPageQuery(query) ? parsePageWindow(query) : undefined,
    );
  }

  @Post("connections")
  async create(
    @Param("slug") slug: string | undefined,
    @Body() body: CreateOwnedConnectionDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const scope = this.scope(actor, slug);
    if (slug !== undefined && (body.institutionId || body.ownerScope === "platform")) {
      throw new AppError(400, "MCP_OWNER_FORBIDDEN");
    }
    if (slug === undefined && !body.institutionId && body.ownerScope !== "platform") {
      throw new AppError(400, "MCP_OWNER_REQUIRED");
    }
    const institution =
      slug === undefined
        ? await this.mcp.resolveInstitution(body.institutionId)
        : { institutionId: scope.institutionId, institutionSlug: slug };
    return this.mcp.createConnection({
      ...scope,
      ...institution,
      portal: slug === undefined ? "platform" : "workspace",
      name: body.name,
      endpoint: body.endpoint,
      referenceAdapter: body.referenceAdapter,
      authType: body.authType,
      bearerToken: body.bearerToken,
    });
  }

  @Patch("connections/:connectionId")
  update(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Body() body: CreateConnectionDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.updateConnection({
      ...this.scope(actor, slug),
      connectionId,
      name: body.name,
      endpoint: body.endpoint,
      referenceAdapter: body.referenceAdapter,
      authType: body.authType,
      bearerToken: body.bearerToken,
    });
  }

  @Delete("connections/:connectionId")
  async remove(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    await this.mcp.deleteConnection({ ...this.scope(actor, slug), connectionId });
    return { ok: true };
  }

  @Post("connections/:connectionId/discover")
  @HttpCode(200)
  discover(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.discover({ ...this.scope(actor, slug), connectionId });
  }

  @Post("connections/:connectionId/test")
  @HttpCode(200)
  test(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.testConnection({ ...this.scope(actor, slug), connectionId });
  }

  @Put("connections/:connectionId/publication")
  setPublication(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Body() body: PublicationDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.setPublication({
      ...this.scope(actor, slug),
      connectionId,
      published: body.published,
      expectedDiscoveryRevision: body.expectedDiscoveryRevision,
      expectedPublishedRevision: body.expectedPublishedRevision,
    });
  }

  @Post("connections/:connectionId/tools/:toolId/active")
  @HttpCode(200)
  setActive(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Param("toolId", ParseUUIDPipe) toolId: string,
    @Body() body: ToolActiveDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.setToolActive({
      ...this.scope(actor, slug),
      connectionId,
      toolId,
      isActive: body.isActive,
    });
  }

  @Post("connections/:connectionId/skills/:skillId/active")
  @HttpCode(200)
  setSkillActive(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Param("skillId", ParseUUIDPipe) skillId: string,
    @Body() body: SkillActiveDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.setSkillActive({
      ...this.scope(actor, slug),
      connectionId,
      skillId,
      isActive: body.isActive,
    });
  }

  @Post("connections/:connectionId/tools/:toolId/test")
  @HttpCode(200)
  testTool(
    @Param("slug") slug: string | undefined,
    @Param("connectionId", ParseUUIDPipe) connectionId: string,
    @Param("toolId", ParseUUIDPipe) toolId: string,
    @Body() body: CallToolDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.mcp.testTool({
      ...this.scope(actor, slug),
      connectionId,
      toolId,
      args: body.arguments,
    });
  }
}

@Controller("workspaces/:slug/mcp")
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Get("connections")
  async connections(@Param("slug") slug: string, @CurrentActor() actor: RequestActor | undefined) {
    const { membership } = requireWorkspace(actor, slug);
    return { connections: await this.mcp.listConnections(membership.institutionId) };
  }

  @Get("tools")
  async tools(@Param("slug") slug: string, @CurrentActor() actor: RequestActor | undefined) {
    const { membership } = requireWorkspace(actor, slug);
    return { tools: await this.mcp.listTools(membership.institutionId) };
  }

  @Post("tools/:toolId/call")
  @HttpCode(200)
  async call(
    @Param("slug") slug: string,
    @Param("toolId") toolId: string,
    @Body() body: CallToolDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.callToolById({
      institutionId: membership.institutionId,
      toolId,
      args: body.arguments,
    });
  }
}
