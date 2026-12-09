import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requireWorkspace } from "../common/access";
import { AppError } from "../common/errors";
import { McpService } from "./mcp.service";

class CreateConnectionDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsUrl({ require_tld: false })
  @MaxLength(2048)
  endpoint!: string;

  @Type(() => Boolean)
  @IsBoolean()
  referenceAdapter = false;

  @IsIn(["none", "bearer_token"])
  authType: "none" | "bearer_token" = "none";

  @IsOptional()
  @IsString()
  @MinLength(32)
  @MaxLength(4096)
  bearerToken?: string;
}

class UpdateConnectionDto extends CreateConnectionDto {}

class ToolActiveDto {
  @Type(() => Boolean)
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
    const institutionId = actor.globalRole === "platform_admin"
      ? null
      : actor.memberships.find((membership) => membership.membershipStatus === "active")
          ?.institutionId ?? null;
    return { connections: await this.mcp.reference(institutionId) };
  }
}

@Controller("workspaces/:slug/mcp")
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Get("connections")
  async connections(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireWorkspace(actor, slug);
    return { connections: await this.mcp.listConnections(membership.institutionId) };
  }

  @Post("connections")
  @HttpCode(201)
  async create(
    @Param("slug") slug: string,
    @Body() body: CreateConnectionDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.createConnection({
      actorId: user.userId,
      institutionId: membership.institutionId,
      institutionSlug: slug,
      name: body.name,
      endpoint: body.endpoint,
      referenceAdapter: body.referenceAdapter,
      authType: body.authType,
      bearerToken: body.bearerToken,
    });
  }

  @Patch("connections/:connectionId")
  async update(
    @Param("slug") slug: string,
    @Param("connectionId") connectionId: string,
    @Body() body: UpdateConnectionDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.updateConnection({
      actorId: user.userId,
      institutionId: membership.institutionId,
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
    @Param("slug") slug: string,
    @Param("connectionId") connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    await this.mcp.deleteConnection({
      actorId: user.userId,
      institutionId: membership.institutionId,
      connectionId,
    });
    return { ok: true };
  }

  @Post("connections/:connectionId/discover")
  @HttpCode(200)
  async discover(
    @Param("slug") slug: string,
    @Param("connectionId") connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.discover({
      actorId: user.userId,
      institutionId: membership.institutionId,
      connectionId,
    });
  }

  @Post("connections/:connectionId/test")
  @HttpCode(200)
  async test(
    @Param("slug") slug: string,
    @Param("connectionId") connectionId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.testConnection({
      actorId: user.userId,
      institutionId: membership.institutionId,
      connectionId,
    });
  }

  @Get("tools")
  async tools(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireWorkspace(actor, slug);
    return { tools: await this.mcp.listTools(membership.institutionId) };
  }

  @Post("tools/:toolId/active")
  @HttpCode(200)
  async setActive(
    @Param("slug") slug: string,
    @Param("toolId") toolId: string,
    @Body() body: ToolActiveDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.mcp.setToolActive({
      actorId: user.userId,
      institutionId: membership.institutionId,
      toolId,
      isActive: body.isActive,
    });
  }

  @Post("tools/:toolId/call")
  @HttpCode(200)
  async call(
    @Param("slug") slug: string,
    @Param("toolId") toolId: string,
    @Body() body: CallToolDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireWorkspace(actor, slug);
    return this.mcp.callToolById({
      institutionId: membership.institutionId,
      toolId,
      args: body.arguments,
    });
  }
}
