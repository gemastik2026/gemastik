import { createHash, timingSafeEqual } from "node:crypto";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { HttpException } from "@nestjs/common";
import type { AppConfig } from "../config/configuration";

function safeEqual(provided: string, expected: string): boolean {
  const left = createHash("sha256").update(provided, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(left, right);
}

export function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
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
      config.DUKCAPIL_ADMIN_ORIGINS.map((origin) => normalizeOrigin(origin)).filter(
        (origin): origin is string => origin !== null,
      ),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) return true;
    const submitted = request.header("origin") ?? request.header("referer");
    const normalized = normalizeOrigin(submitted);
    if (normalized === null || !this.allowed.has(normalized)) {
      throw new HttpException("Origin permintaan tidak diizinkan", 403);
    }
    return true;
  }
}

@Injectable()
export class IntegrationTokenGuard implements CanActivate {
  private readonly expected: string;

  constructor(configService: ConfigService) {
    this.expected = configService.getOrThrow<AppConfig>("app").DUKCAPIL_INTEGRATION_TOKEN;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const provided = request.header("x-integration-token") ?? "";
    if (!provided || !safeEqual(provided, this.expected)) {
      throw new HttpException("Unauthorized", 401);
    }
    return true;
  }
}
