import { createHash, timingSafeEqual } from "node:crypto";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { AppConfig } from "../config/configuration";
import { PpidHttpError } from "../common/errors";

export type IntegrationRequest = Request & {
  credentialId?: string | undefined;
  credentialFingerprint?: string | undefined;
};

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
}

@Injectable()
export class IntegrationAuthGuard implements CanActivate {
  private readonly config: AppConfig;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.PPID_INTEGRATION_TOKEN;
    if (!expected) throw new PpidHttpError(500, "Integration not configured");

    const request = context.switchToHttp().getRequest<IntegrationRequest>();
    const header = request.header("authorization") ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";

    if (!provided) throw new PpidHttpError(401, "Unauthorized");
    const candidate = digest(provided);
    const expectedDigest = digest(expected);
    if (candidate.length !== expectedDigest.length || !timingSafeEqual(candidate, expectedDigest)) {
      throw new PpidHttpError(401, "Unauthorized");
    }

    request.credentialId = provided;
    request.credentialFingerprint = fingerprint(provided);
    return true;
  }
}

@Injectable()
export class IntegrationRateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, number[]>();
  private readonly limit: number;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.limit = config.PPID_INTEGRATION_RATE_PER_MINUTE + config.PPID_INTEGRATION_BURST;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<IntegrationRequest>();
    const key = request.credentialFingerprint ?? "";
    const now = Date.now();
    const window = (this.windows.get(key) ?? []).filter((value) => now - value < 60_000);

    if (window.length >= this.limit) {
      this.windows.set(key, window);
      const retryAfter = Math.max(1, Math.ceil((60_000 - (now - requiredValue(window[0]))) / 1000));
      throw new PpidHttpError(429, "Rate limit exceeded", {
        "Retry-After": String(retryAfter),
      });
    }

    window.push(now);
    this.windows.set(key, window);
    if (this.windows.size > 1000) {
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) this.windows.delete(oldest);
    }
    return true;
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
