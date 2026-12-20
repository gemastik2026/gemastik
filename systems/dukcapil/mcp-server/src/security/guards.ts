import { createHash, timingSafeEqual } from "node:crypto";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import type { InstitutionMcpConfig } from "../config/configuration";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
const fingerprint = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);

function reject(response: Response, status: number, message: string): boolean {
  response.status(status).json({ error: message });
  return false;
}

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowed: Set<string>;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<InstitutionMcpConfig>("app");
    this.allowed = new Set(config.allowedOrigins);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const origin = request.headers.origin;
    if (!origin || this.allowed.has(origin)) return true;
    return reject(response, 403, "Forbidden");
  }
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly expected: Buffer[];

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<InstitutionMcpConfig>("app");
    this.expected = config.accessTokens.map(digest);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const header = request.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const candidate = digest(provided);
    let authenticated = false;
    for (const value of this.expected) {
      authenticated = timingSafeEqual(candidate, value) || authenticated;
    }
    if (!provided || !authenticated) return reject(response, 401, "Unauthorized");
    response.locals["credentialId"] = fingerprint(provided);
    return true;
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly now = Date.now;
  private readonly windows = new Map<string, { startedAt: number; count: number }>();
  private readonly limitPerMinute: number;

  constructor(configService: ConfigService) {
    this.limitPerMinute = configService.getOrThrow<InstitutionMcpConfig>("app").rateLimitPerMinute;
  }

  canActivate(context: ExecutionContext): boolean {
    const response = context.switchToHttp().getResponse<Response>();
    const key = String(response.locals["credentialId"] ?? "");
    const current = this.now();
    const previous = this.windows.get(key);
    const bucket =
      !previous || current - previous.startedAt >= 60_000
        ? { startedAt: current, count: 0 }
        : previous;
    bucket.count += 1;
    this.windows.set(key, bucket);
    if (bucket.count > this.limitPerMinute) {
      return reject(response, 429, "Rate limit exceeded");
    }
    return true;
  }
}
