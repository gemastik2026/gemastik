import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { AppConfig } from "../config/configuration";
import { PpidHttpError } from "../common/errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || !url.host) return null;
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}`;
  } catch {
    return null;
  }
}

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly config: AppConfig;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    const submitted = request.header("origin") || request.header("referer");
    const normalized = normalizeOrigin(submitted);

    const allowed = new Set<string>();
    for (const origin of this.config.CORS_ORIGINS) {
      const value = normalizeOrigin(origin);
      if (value) allowed.add(value);
    }

    for (const hostHeader of [
      request.header("x-forwarded-host"),
      request.header("host"),
      process.env["VERCEL_URL"],
    ]) {
      if (!hostHeader) continue;
      const cleaned = hostHeader.trim();
      if (!cleaned) continue;
      if (cleaned.startsWith("http")) {
        const value = normalizeOrigin(cleaned);
        if (value) allowed.add(value);
      } else {
        const secure = normalizeOrigin(`https://${cleaned}`);
        const plain = normalizeOrigin(`http://${cleaned}`);
        if (secure) allowed.add(secure);
        if (plain) allowed.add(plain);
      }
    }

    if (!normalized || !allowed.has(normalized)) {
      throw new PpidHttpError(403, "Origin permintaan tidak diizinkan");
    }
    return true;
  }
}
