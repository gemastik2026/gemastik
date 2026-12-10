import { Body, Controller, Get, HttpCode, Post, Res, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import type { AppConfig } from "../config/configuration";
import { LoginDto } from "../common/dto";
import { toUserRead } from "../common/serializers";
import type { UserEntity } from "../users/user.entity";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { CurrentUser } from "./current-user.decorator";
import { OriginGuard } from "./origin.guard";

function cookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAMESITE,
    path: "/",
    ...(config.COOKIE_DOMAIN ? { domain: config.COOKIE_DOMAIN } : {}),
  };
}

@Controller("api/auth")
export class AuthController {
  private readonly config: AppConfig;

  constructor(
    private readonly auth: AuthService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  @Post("login")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  async login(@Body() body: LoginDto, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.login(body.username, body.password);
    response.cookie("access_token", result.token, {
      ...cookieOptions(this.config),
      maxAge: this.config.ACCESS_TOKEN_EXPIRE_MINUTES * 60 * 1000,
    });
    return { message: "Login berhasil", user: toUserRead(result.user) };
  }

  @Post("logout")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  logout(@Res({ passthrough: true }) response: Response) {
    response.clearCookie("access_token", cookieOptions(this.config));
    return { message: "Logout berhasil" };
  }

  @Get("me")
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: UserEntity) {
    return toUserRead(user);
  }
}
