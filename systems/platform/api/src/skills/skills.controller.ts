import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { IsIn, IsInt, Min } from "class-validator";
import { Type } from "class-transformer";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requirePlatformAdmin } from "../common/access";
import {
  isNumberedPageQuery,
  parsePageWindow,
  type NumberedPageQuery,
} from "../common/pagination";
import { SkillsService, type SkillScope } from "./skills.service";

class LifecycleDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedLockVersion!: number;
}

class PublicationDto extends LifecycleDto {
  @IsIn(["published", "unpublished"])
  status!: "published" | "unpublished";
}

class DeleteSkillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedLockVersion!: number;
}

function workspaceScope(actor: RequestActor | undefined, slug: string): SkillScope {
  const { user, membership } = requireInstitutionAdmin(actor, slug);
  return {
    actorId: user.userId,
    portal: "workspace",
    institutionId: membership.institutionId,
    institutionSlug: slug,
  };
}

function platformScope(actor: RequestActor | undefined): SkillScope {
  const user = requirePlatformAdmin(actor);
  return {
    actorId: user.userId,
    portal: "platform",
    institutionId: null,
    institutionSlug: null,
  };
}

function contentDisposition(filename: string) {
  return `attachment; filename="${filename.replace(/["\\\r\n]/g, "_")}"`;
}

@Controller("workspaces/:slug/skills")
export class WorkspaceSkillsController {
  constructor(private readonly skills: SkillsService) {}

  @Get()
  async list(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Query("search") search?: string,
    @Query("status") status?: string,
  ) {
    return {
      skills: await this.skills.list(workspaceScope(actor, slug), { search, status }),
    };
  }

  @Post("validate")
  @HttpCode(200)
  validate(
    @Param("slug") slug: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    workspaceScope(actor, slug);
    return { validation: this.skills.validateFiles(body) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Param("slug") slug: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.save(workspaceScope(actor, slug), body);
  }

  @Get(":skillId")
  async detail(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.detail(workspaceScope(actor, slug), skillId);
  }

  @Post(":skillId/revisions")
  @HttpCode(200)
  async saveRevision(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: Record<string, unknown>,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.save(workspaceScope(actor, slug), { ...body, skillId });
  }

  @Post(":skillId/duplicate")
  @HttpCode(200)
  async duplicate(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.duplicate(workspaceScope(actor, slug), skillId, body);
  }

  @Delete(":skillId")
  async remove(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: DeleteSkillDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.hardDelete(
      workspaceScope(actor, slug),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Get(":skillId/download")
  async download(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const result = await this.skills.downloadArchive(workspaceScope(actor, slug), skillId);
    response.setHeader("Content-Type", result.contentType);
    response.setHeader("Content-Disposition", contentDisposition(result.filename));
    response.send(Buffer.from(result.bytes));
  }

  @Get(":skillId/files/:fileId/download")
  async downloadFile(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Param("fileId") fileId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const result = await this.skills.readFile(
      workspaceScope(actor, slug),
      skillId,
      fileId,
    );
    response.setHeader("Content-Type", result.contentType);
    response.setHeader("Content-Disposition", contentDisposition(result.filename));
    response.send(Buffer.from(result.bytes));
  }

  @Post(":skillId/archive")
  @HttpCode(200)
  async archive(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: LifecycleDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.archive(
      workspaceScope(actor, slug),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Post(":skillId/restore")
  @HttpCode(200)
  async restore(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: LifecycleDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.restore(
      workspaceScope(actor, slug),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Post(":skillId/publication")
  @HttpCode(200)
  async publication(
    @Param("slug") slug: string,
    @Param("skillId") skillId: string,
    @Body() body: PublicationDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.publish(
      workspaceScope(actor, slug),
      skillId,
      body.expectedLockVersion,
      body.status,
    );
  }
}

@Controller("platform/skills")
export class PlatformSkillsController {
  constructor(private readonly skills: SkillsService) {}

  @Get()
  async list(
    @CurrentActor() actor: RequestActor | undefined,
    @Query() query: NumberedPageQuery & {
      search?: string;
      status?: string;
      owner?: string;
    },
  ) {
    const scope = platformScope(actor);
    let ownerInstitutionId: string | null | undefined;
    if (query.owner === "platform") ownerInstitutionId = null;
    else if (query.owner && query.owner !== "all") ownerInstitutionId = query.owner;
    const filters = {
      search: query.search,
      status: query.status,
      ownerInstitutionId,
    };
    if (isNumberedPageQuery(query)) {
      const window = parsePageWindow(query);
      const page = await this.skills.listPage(scope, filters, window);
      return { ...page, skills: page.items };
    }
    return {
      skills: await this.skills.list(scope, filters),
    };
  }

  @Post("validate")
  @HttpCode(200)
  validate(
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    platformScope(actor);
    return { validation: this.skills.validateFiles(body) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.save(platformScope(actor), body);
  }

  @Get(":skillId")
  async detail(
    @Param("skillId") skillId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.detail(platformScope(actor), skillId);
  }

  @Post(":skillId/revisions")
  @HttpCode(200)
  async saveRevision(
    @Param("skillId") skillId: string,
    @Body() body: Record<string, unknown>,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.save(platformScope(actor), { ...body, skillId });
  }

  @Post(":skillId/duplicate")
  @HttpCode(200)
  async duplicate(
    @Param("skillId") skillId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.duplicate(platformScope(actor), skillId, body);
  }

  @Delete(":skillId")
  async remove(
    @Param("skillId") skillId: string,
    @Body() body: DeleteSkillDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.hardDelete(
      platformScope(actor),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Get(":skillId/download")
  async download(
    @Param("skillId") skillId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const result = await this.skills.downloadArchive(platformScope(actor), skillId);
    response.setHeader("Content-Type", result.contentType);
    response.setHeader("Content-Disposition", contentDisposition(result.filename));
    response.send(Buffer.from(result.bytes));
  }

  @Get(":skillId/files/:fileId/download")
  async downloadFile(
    @Param("skillId") skillId: string,
    @Param("fileId") fileId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res() response: Response,
  ) {
    const result = await this.skills.readFile(
      platformScope(actor),
      skillId,
      fileId,
    );
    response.setHeader("Content-Type", result.contentType);
    response.setHeader("Content-Disposition", contentDisposition(result.filename));
    response.send(Buffer.from(result.bytes));
  }

  @Post(":skillId/archive")
  @HttpCode(200)
  async archive(
    @Param("skillId") skillId: string,
    @Body() body: LifecycleDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.archive(
      platformScope(actor),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Post(":skillId/restore")
  @HttpCode(200)
  async restore(
    @Param("skillId") skillId: string,
    @Body() body: LifecycleDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.restore(
      platformScope(actor),
      skillId,
      body.expectedLockVersion,
    );
  }

  @Post(":skillId/publication")
  @HttpCode(200)
  async publication(
    @Param("skillId") skillId: string,
    @Body() body: PublicationDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.skills.publish(
      platformScope(actor),
      skillId,
      body.expectedLockVersion,
      body.status,
    );
  }
}
