import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { AuthService } from "./auth.service";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly config: AppConfig;

  constructor(
    configService: ConfigService,
    private readonly auth: AuthService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    const internalToken = request.header("x-internal-token");
    if (
      internalToken &&
      AuthService.constantTimeEqual(internalToken, this.config.INTERNAL_API_TOKEN)
    ) {
      return true;
    }

    const origin = request.header("origin");
    if (!origin) throw new AppError(400, "ORIGIN_MISSING");
    let originUrl: string;
    try {
      originUrl = new URL(origin).origin;
    } catch {
      throw new AppError(400, "ORIGIN_MISMATCH");
    }
    const allowed = new Set<string>([
      new URL(this.config.APP_URL).origin,
      ...(this.config.TRUSTED_ORIGIN ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => {
          try {
            return new URL(value).origin;
          } catch {
            return value;
          }
        }),
    ]);
    if (!allowed.has(originUrl)) {
      throw new AppError(400, "ORIGIN_MISMATCH");
    }
    return true;
  }
}
