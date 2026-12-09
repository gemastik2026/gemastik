import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import type { AppConfig } from "../config/configuration";
import type { RequestActor } from "../common/actor";
import { AppError } from "../common/errors";
import { CurrentActor } from "../common/current-actor.decorator";
import { AuthService } from "./auth.service";
import {
  AcceptInvitationDto,
  LoginDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
} from "./auth.dto";
import { Public } from "./decorators";

function sessionCookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: new URL(config.APP_URL).protocol === "https:",
    path: "/",
    maxAge: config.SESSION_TTL_SECONDS * 1000,
  };
}

function citizenCookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: new URL(config.APP_URL).protocol === "https:",
    path: "/",
    maxAge: config.CITIZEN_SESSION_TTL_SECONDS * 1000,
  };
}

@Controller("auth")
export class AuthController {
  private readonly config: AppConfig;

  constructor(
    private readonly auth: AuthService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.login({
      email: body.email,
      password: body.password,
      ip: request.ip,
      userAgent: request.header("user-agent"),
    });
    response.cookie(
      this.config.SESSION_COOKIE_NAME,
      result.token,
      sessionCookieOptions(this.config),
    );
    return {
      user: result.actor,
      expiresAt: result.expiresAt,
    };
  }

  @Post("logout")
  @HttpCode(200)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = request.cookies?.[this.config.SESSION_COOKIE_NAME] as
      | string
      | undefined;
    await this.auth.logout(token);
    response.clearCookie(this.config.SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: new URL(this.config.APP_URL).protocol === "https:",
    });
    return { ok: true };
  }

  @Get("session")
  session(@CurrentActor() actor: RequestActor | undefined) {
    if (!actor || actor.kind !== "user") {
      throw new AppError(401, "UNAUTHENTICATED");
    }
    const active = actor.memberships.filter(
      (item) => item.membershipStatus === "active",
    );
    return {
      user: actor,
      activeInstitution: active[0] ?? null,
    };
  }

  @Public()
  @Post("password-reset")
  @HttpCode(202)
  requestPasswordReset(@Body() body: PasswordResetRequestDto) {
    return this.auth.requestPasswordReset(body.email);
  }

  @Public()
  @Post("password-reset/confirm")
  @HttpCode(200)
  async confirmPasswordReset(@Body() body: PasswordResetConfirmDto) {
    await this.auth.confirmPasswordReset(body.token, body.password);
    return { ok: true };
  }

  @Public()
  @Post("citizen-session")
  @HttpCode(201)
  async createCitizenSession(@Res({ passthrough: true }) response: Response) {
    const result = await this.auth.createCitizenSession();
    response.cookie(
      this.config.CITIZEN_COOKIE_NAME,
      result.bindingHash,
      citizenCookieOptions(this.config),
    );
    return { expiresAt: result.expiresAt };
  }

  @Public()
  @Post("invitations/accept")
  @HttpCode(200)
  async acceptInvitation(
    @Body() body: AcceptInvitationDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.acceptInvitation({
      token: body.token,
      password: body.password,
      displayName: body.displayName,
    });
    response.cookie(
      this.config.SESSION_COOKIE_NAME,
      result.token,
      sessionCookieOptions(this.config),
    );
    return {
      institutionSlug: result.institutionSlug,
      user: result.actor,
    };
  }
}
