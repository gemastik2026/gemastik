import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { InstitutionMcpConfig } from "../core/config";
import type { CredentialRequest } from "./mcp-bearer.guard";

type Bucket = { startedAt: number; count: number };

@Injectable()
export class McpRateLimitGuard implements CanActivate {
  private readonly limit: number;
  private readonly windows = new Map<string, Bucket>();

  constructor(configService: ConfigService) {
    this.limit = configService.getOrThrow<InstitutionMcpConfig>("mcp").rateLimitPerMinute;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<CredentialRequest>();
    const key = request.credentialId ?? "";
    const current = Date.now();
    const previous = this.windows.get(key);
    const bucket =
      !previous || current - previous.startedAt >= 60_000
        ? { startedAt: current, count: 0 }
        : previous;
    bucket.count += 1;
    this.windows.set(key, bucket);
    if (bucket.count > this.limit) {
      throw new HttpException({ error: "Rate limit exceeded" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
