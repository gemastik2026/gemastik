import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CookieOptions, Request, Response } from "express";
import type { AdminUserEntity } from "../applications/admin-user.entity";
import type { AppConfig } from "../config/configuration";
import { AdminAuthGuard, currentAdmin } from "./admin-auth.guard";
import { LoginDto } from "./auth.dto";
import { AuthService } from "./auth.service";
import { OriginGuard } from "./origin.guard";

@Controller("api")
export class AuthController {
  private readonly config: AppConfig;

  constructor(
    private readonly auth: AuthService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: this.config.cookieSameSite,
      ...(this.config.cookieDomain ? { domain: this.config.cookieDomain } : {}),
      path: "/",
    };
  }

  private view(admin: AdminUserEntity): { id: string; username: string } {
    return { id: admin.id, username: admin.username };
  }

  @Post("auth/login")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  async login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.auth.checkLoginRateLimit(request.ip);
    const admin = await this.auth.authenticate(body.username, body.password);
    response.cookie("access_token", this.auth.createToken(admin), {
      ...this.cookieOptions(),
      maxAge: this.config.sessionExpireMinutes * 60 * 1000,
    });
    return this.view(admin);
  }

  @Get("auth/me")
  @UseGuards(AdminAuthGuard)
  me(@Req() request: Request) {
    return this.view(currentAdmin(request));
  }

  @Post("auth/logout")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  logout(@Res({ passthrough: true }) response: Response) {
    response.clearCookie("access_token", this.cookieOptions());
    return { message: "Logout berhasil" };
  }
}
