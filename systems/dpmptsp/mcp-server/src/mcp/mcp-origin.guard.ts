import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { InstitutionMcpConfig } from "../core/config";

@Injectable()
export class McpOriginGuard implements CanActivate {
  private readonly allowed: Set<string>;

  constructor(configService: ConfigService) {
    this.allowed = new Set(configService.getOrThrow<InstitutionMcpConfig>("mcp").allowedOrigins);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.header("origin");
    if (!origin || this.allowed.has(origin)) return true;
    throw new HttpException({ error: "Forbidden" }, HttpStatus.FORBIDDEN);
  }
}
