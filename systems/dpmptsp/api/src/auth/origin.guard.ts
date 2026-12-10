import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { AppConfig } from "../config/configuration";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.host) return null;
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}`;
  } catch {
    return null;
  }
}

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowed: Set<string>;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.allowed = new Set(
      config.adminOrigins
        .map((origin) => normalizeOrigin(origin))
        .filter((origin): origin is string => Boolean(origin)),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;
    const submitted = request.header("origin") ?? request.header("referer");
    const normalized = normalizeOrigin(submitted);
    if (!normalized || !this.allowed.has(normalized)) {
      throw new HttpException(
        { detail: "Origin permintaan tidak diizinkan" },
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
