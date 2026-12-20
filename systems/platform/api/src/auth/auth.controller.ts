import { Body, Controller, Get, HttpCode, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { isSecureAppUrl, type AppConfig } from "../config/configuration";
import type { RequestActor } from "../common/actor";
import { AppError } from "../common/errors";
import { CurrentActor } from "../common/current-actor.decorator";
import { isRecord } from "../common/value";
import { AuthService } from "./auth.service";
import { LoginDto } from "./auth.dto";
import { Public } from "./decorators";

function sessionCookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureAppUrl(config.APP_URL),
    path: "/",
    maxAge: config.SESSION_TTL_SECONDS * 1000,
  };
}

function citizenCookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureAppUrl(config.APP_URL),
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
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const cookies: unknown = request.cookies;
    const rawToken = isRecord(cookies) ? cookies[this.config.SESSION_COOKIE_NAME] : undefined;
    const token = typeof rawToken === "string" ? rawToken : undefined;
    await this.auth.logout(token);
    response.clearCookie(this.config.SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: isSecureAppUrl(this.config.APP_URL),
    });
    return { ok: true };
  }

  @Get("session")
  session(@CurrentActor() actor: RequestActor | undefined) {
    if (!actor || actor.kind !== "user") {
      throw new AppError(401, "UNAUTHENTICATED");
    }
    const active = actor.memberships.filter((item) => item.membershipStatus === "active");
    return {
      user: actor,
      activeInstitution: active[0] ?? null,
    };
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
}
