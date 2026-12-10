import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { AuthService } from "./auth.service";
import { LoginDto } from "./auth.dto";
import { CurrentAdmin } from "./current-admin.decorator";
import { OriginGuard } from "./guards";
import { SessionGuard } from "./session.guard";
import type { AdminUser } from "../database/entities";

@Controller("api/auth")
@UseGuards(OriginGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("login")
  @HttpCode(200)
  async login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    try {
      this.auth.checkLoginRateLimit(request.ip ?? "unknown");
    } catch {
      throw new HttpException("Terlalu banyak percobaan login", 429);
    }

    let admin: AdminUser;
    try {
      admin = await this.auth.authenticate(body.username, body.password);
    } catch {
      throw new HttpException("Username atau password salah", 401);
    }

    const token = this.auth.createAccessToken(admin.username);
    response.cookie("access_token", token, {
      ...this.auth.cookieOptions(),
      maxAge: this.auth.sessionMaxAgeMs,
    });
    return { id: admin.id, username: admin.username };
  }

  @Get("me")
  @UseGuards(SessionGuard)
  me(@CurrentAdmin() admin: AdminUser) {
    return { id: admin.id, username: admin.username };
  }

  @Post("logout")
  @HttpCode(200)
  logout(@Res({ passthrough: true }) response: Response) {
    response.clearCookie("access_token", this.auth.cookieOptions());
    return { message: "Logout berhasil" };
  }
}
