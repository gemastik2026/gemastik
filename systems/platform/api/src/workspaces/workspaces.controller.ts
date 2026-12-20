import { randomUUID } from "node:crypto";
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import { IsEmail, IsIn, IsString, MaxLength, MinLength } from "class-validator";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requireUser, requireWorkspace } from "../common/access";
import { AppError } from "../common/errors";
import { StorageService } from "../storage/storage.service";
import { WorkspacesService, type AuditQuery } from "./workspaces.service";
import { isNumberedPageQuery, parsePageWindow, type NumberedPageQuery } from "../common/pagination";

class UpdateMemberDto {
  @IsString()
  @MinLength(1)
  status!: "active" | "inactive";
}

class CreateInstitutionDto {
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  slug!: string;
}

class CreateInstitutionMemberDto {
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  displayName!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password!: string;
}

class InstitutionStatusDto {
  @IsIn(["active", "inactive"])
  status!: "active" | "inactive";
}

class InstitutionLogoDto {
  @IsIn(["image/png", "image/jpeg", "image/webp"])
  contentType!: "image/png" | "image/jpeg" | "image/webp";

  @IsString()
  @MinLength(16)
  contentBase64!: string;
}

@Controller("workspaces")
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  list(@CurrentActor() actor: RequestActor | undefined) {
    const user = requireUser(actor);
    return { workspaces: user.memberships };
  }

  @Get(":slug")
  async overview(@Param("slug") slug: string, @CurrentActor() actor: RequestActor | undefined) {
    const { user, membership } = requireWorkspace(actor, slug);
    return this.workspaces.overview({
      user,
      membership,
    });
  }

  @Get(":slug/members")
  async members(@Param("slug") slug: string, @CurrentActor() actor: RequestActor | undefined) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    return { members: await this.workspaces.listMembers(membership.institutionId) };
  }

  @Post(":slug/members/:memberId/status")
  @HttpCode(200)
  async updateMember(
    @Param("slug") slug: string,
    @Param("memberId") memberId: string,
    @Body() body: UpdateMemberDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    await this.workspaces.updateMemberStatus({
      institutionId: membership.institutionId,
      memberId,
      status: body.status,
    });
    return { ok: true };
  }

  @Get(":slug/audit")
  async audit(
    @Param("slug") slug: string,
    @Query() query: AuditQuery & NumberedPageQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    const numbered = isNumberedPageQuery(query);
    const window = parsePageWindow(query, { pageSize: 50, maxPageSize: 200 });
    return this.workspaces.audit(membership.institutionId, {
      ...query,
      numbered,
      page: window.page,
      pageSize: window.pageSize,
    });
  }
}

@Controller("platform/audit")
export class PlatformAuditController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  async list(
    @Query() query: AuditQuery & NumberedPageQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const numbered = isNumberedPageQuery(query);
    const window = parsePageWindow(query, { pageSize: 50, maxPageSize: 200 });
    return this.workspaces.platformAudit({
      ...query,
      numbered,
      page: window.page,
      pageSize: window.pageSize,
    });
  }
}

@Controller("platform/dashboard")
export class PlatformDashboardController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  async get(
    @Query("page") page: string | undefined,
    @Query("pageSize") pageSize: string | undefined,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const window = parsePageWindow({ page, pageSize }, { pageSize: 8, maxPageSize: 100 });
    return this.workspaces.dashboard(window);
  }
}

@Controller("platform/institutions")
export class PlatformInstitutionsController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  async list(
    @Query()
    query: NumberedPageQuery & { search?: string | undefined; status?: string | undefined },
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    if (isNumberedPageQuery(query)) {
      const window = parsePageWindow(query);
      return this.workspaces.listInstitutionsPage({
        ...window,
        search: query.search?.trim().slice(0, 120),
        status: query.status,
      });
    }
    return { institutions: await this.workspaces.listInstitutions() };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Body() body: CreateInstitutionDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.workspaces.createInstitution({
      actorId: user.userId,
      name: body.name,
      slug: body.slug,
    });
  }

  @Get(":institutionId")
  async detail(
    @Param("institutionId") institutionId: string,
    @Query()
    query: NumberedPageQuery & {
      membersPage?: string | undefined;
      membersPageSize?: string | undefined;
    },
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const numbered =
      isNumberedPageQuery(query) ||
      query.membersPage !== undefined ||
      query.membersPageSize !== undefined;
    const window = numbered
      ? parsePageWindow(
          {
            page: query.membersPage ?? query.page,
            pageSize: query.membersPageSize ?? query.pageSize,
          },
          { pageSize: 25 },
        )
      : undefined;
    const detail = await this.workspaces.institutionDetail(institutionId, window);
    if (!detail) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    return detail;
  }

  @Get(":institutionId/members")
  async members(
    @Param("institutionId") institutionId: string,
    @Query() query: NumberedPageQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const window = parsePageWindow(query);
    return this.workspaces.listMembersPage(institutionId, window);
  }

  @Post(":institutionId/members")
  @HttpCode(201)
  async createMember(
    @Param("institutionId") institutionId: string,
    @Body() body: CreateInstitutionMemberDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const member = await this.workspaces.createInstitutionAdmin({
      institutionId,
      displayName: body.displayName,
      email: body.email,
      password: body.password,
    });
    return { ok: true, member };
  }

  @Patch(":institutionId/status")
  async status(
    @Param("institutionId") institutionId: string,
    @Body() body: InstitutionStatusDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    return this.workspaces.setInstitutionStatus({
      actorId: user.userId,
      institutionId,
      status: body.status,
    });
  }

  @Post(":institutionId/logo")
  @HttpCode(200)
  async logo(
    @Param("institutionId") institutionId: string,
    @Body() body: InstitutionLogoDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const current = await this.workspaces.institutionLogoPath(institutionId);
    if (!current) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    const bytes = Buffer.from(body.contentBase64, "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > 2 * 1024 * 1024) {
      throw new AppError(400, "LOGO_INVALID");
    }
    const extension =
      body.contentType === "image/png" ? "png" : body.contentType === "image/jpeg" ? "jpg" : "webp";
    const path = `${institutionId}/${randomUUID()}.${extension}`;
    await this.storage.putObject({
      bucket: this.storage.buckets.logos,
      key: path,
      body: bytes,
      contentType: body.contentType,
    });
    try {
      await this.workspaces.setInstitutionLogo({
        actorId: user.userId,
        institutionId,
        path,
        previousPath: current.logo_path,
      });
    } catch (error) {
      await this.storage.deleteObject(this.storage.buckets.logos, path).catch(() => undefined);
      throw error;
    }
    if (current.logo_path && current.logo_path !== path) {
      await this.storage
        .deleteObject(this.storage.buckets.logos, current.logo_path)
        .catch(() => undefined);
    }
    return { ok: true, path };
  }

  @Post(":institutionId/members/:memberId/status")
  @HttpCode(200)
  async memberStatus(
    @Param("institutionId") institutionId: string,
    @Param("memberId") memberId: string,
    @Body() body: UpdateMemberDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    await this.workspaces.updateMemberStatus({
      institutionId,
      memberId,
      status: body.status,
    });
    return { ok: true };
  }
}

function requirePlatformAdminActor(actor: RequestActor | undefined) {
  if (!actor || actor.kind !== "user" || actor.globalRole !== "platform_admin") {
    throw new AppError(403, "PLATFORM_ADMIN_REQUIRED");
  }
  return actor;
}
