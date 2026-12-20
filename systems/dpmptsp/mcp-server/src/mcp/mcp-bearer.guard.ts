import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { InstitutionMcpConfig } from "../core/config";

export type CredentialRequest = Request & { credentialId?: string | undefined };

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

@Injectable()
export class McpBearerGuard implements CanActivate {
  private readonly expected: Buffer[];

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<InstitutionMcpConfig>("mcp");
    this.expected = config.accessTokens.map(digest);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<CredentialRequest>();
    const header = request.header("authorization") ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const candidate = digest(provided);
    let authenticated = false;
    for (const value of this.expected) {
      authenticated = timingSafeEqual(candidate, value) || authenticated;
    }
    if (!provided || !authenticated) {
      throw new HttpException({ error: "Unauthorized" }, HttpStatus.UNAUTHORIZED);
    }
    request.credentialId = createHash("sha256").update(provided, "utf8").digest("hex").slice(0, 16);
    return true;
  }
}
