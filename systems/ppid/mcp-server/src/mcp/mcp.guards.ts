import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { PpidMcpConfig } from "../core/config.js";
import { McpHttpError } from "./mcp-http-error.js";

export type McpRequest = Request & {
  credentialFingerprint?: string | undefined;
};

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
const fingerprint = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly expected: Buffer[];

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<PpidMcpConfig>("app");
    this.expected = config.accessTokens.map((token) => digest(token));
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const header = request.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const candidate = digest(provided);
    let authenticated = false;
    for (const value of this.expected) {
      authenticated = timingSafeEqual(candidate, value) || authenticated;
    }
    if (!provided || !authenticated) {
      throw new McpHttpError(401, "Unauthorized");
    }
    request.credentialFingerprint = fingerprint(provided);
    return true;
  }
}

@Injectable()
export class McpOriginGuard implements CanActivate {
  private readonly allowed: Set<string>;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<PpidMcpConfig>("app");
    this.allowed = new Set(config.allowedOrigins);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.headers.origin;
    if (!origin || this.allowed.has(origin)) return true;
    throw new McpHttpError(403, "Forbidden");
  }
}

@Injectable()
export class McpRateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();
  private readonly limit: number;

  constructor(configService: ConfigService) {
    this.limit = configService.getOrThrow<PpidMcpConfig>("app").rateLimitPerMinute;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const key = request.credentialFingerprint ?? "";
    const current = Date.now();
    const previous = this.windows.get(key);
    const bucket =
      !previous || current - previous.startedAt >= 60_000
        ? { startedAt: current, count: 0 }
        : previous;
    bucket.count += 1;
    this.windows.set(key, bucket);
    if (bucket.count > this.limit) {
      throw new McpHttpError(429, "Rate limit exceeded");
    }
    return true;
  }
}
