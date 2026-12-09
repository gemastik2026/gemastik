import { randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import {
  requireInstitutionAdmin,
  requireUser,
  requireWorkspace,
} from "../common/access";
import { AppError } from "../common/errors";
import { AuthService } from "../auth/auth.service";
import { StorageService } from "../storage/storage.service";
import { WorkspacesService } from "./workspaces.service";

class InviteDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  displayName?: string;
}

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
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  async list(@CurrentActor() actor: RequestActor | undefined) {
    const user = requireUser(actor);
    return { workspaces: user.memberships };
  }

  @Get(":slug")
  async overview(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireWorkspace(actor, slug);
    return this.workspaces.overview({
      user,
      membership,
    });
  }

  @Get(":slug/members")
  async members(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    return { members: await this.workspaces.listMembers(membership.institutionId) };
  }

  @Get(":slug/invitations")
  async invitations(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    return {
      invitations: await this.workspaces.listInvitations(membership.institutionId),
    };
  }

  @Post(":slug/invitations")
  @HttpCode(201)
  async invite(
    @Param("slug") slug: string,
    @Body() body: InviteDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    const invitation = await this.auth.createInvitation({
      institutionId: membership.institutionId,
      email: body.email,
      invitedBy: user.userId,
    });
    return {
      invitation,
      inviteUrl: `${process.env.APP_URL ?? "http://localhost:3000"}/login?invitation=${encodeURIComponent(
        invitation.token,
      )}`,
    };
  }

  @Post(":slug/invitations/:invitationId/revoke")
  @HttpCode(200)
  async revoke(
    @Param("slug") slug: string,
    @Param("invitationId") invitationId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    await this.workspaces.revokeInvitation(
      membership.institutionId,
      invitationId,
    );
    return { ok: true };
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
    @Query("limit") limit: string | undefined,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireInstitutionAdmin(actor, slug);
    return {
      events: await this.workspaces.audit(
        membership.institutionId,
        Math.min(Number(limit ?? 50) || 50, 200),
      ),
    };
  }
}

@Controller("platform/audit")
export class PlatformAuditController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  async list(
    @Query("limit") limit: string | undefined,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    return {
      events: await this.workspaces.platformAudit(
        Math.min(Number(limit ?? 100) || 100, 200),
      ),
    };
  }
}

@Controller("platform/dashboard")
export class PlatformDashboardController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  async get(@CurrentActor() actor: RequestActor | undefined) {
    requirePlatformAdminActor(actor);
    return this.workspaces.dashboard();
  }
}

@Controller("platform/institutions")
export class PlatformInstitutionsController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly auth: AuthService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  async list(@CurrentActor() actor: RequestActor | undefined) {
    requirePlatformAdminActor(actor);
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
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    requirePlatformAdminActor(actor);
    const detail = await this.workspaces.institutionDetail(institutionId);
    if (!detail) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    return detail;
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

  @Post(":institutionId/invitations")
  @HttpCode(201)
  async invite(
    @Param("institutionId") institutionId: string,
    @Body() body: InviteDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const user = requirePlatformAdminActor(actor);
    const invitation = await this.auth.createInvitation({
      institutionId,
      email: body.email,
      invitedBy: user.userId,
    });
    return {
      invitation,
      inviteUrl: `${process.env.APP_URL ?? "http://localhost:3000"}/login?invitation=${encodeURIComponent(
        invitation.token,
      )}`,
    };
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
    const extension = body.contentType === "image/png"
      ? "png"
      : body.contentType === "image/jpeg" ? "jpg" : "webp";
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
      await this.storage.deleteObject(this.storage.buckets.logos, current.logo_path).catch(() => undefined);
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
