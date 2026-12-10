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
import { constantTimeEqual } from "./security";

@Injectable()
export class IntegrationTokenGuard implements CanActivate {
  private readonly expected: string;

  constructor(configService: ConfigService) {
    this.expected = configService.getOrThrow<AppConfig>("app").integrationToken;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const provided = request.header("x-integration-token") ?? "";
    if (!provided || !constantTimeEqual(provided, this.expected)) {
      throw new HttpException({ detail: "Unauthorized" }, HttpStatus.UNAUTHORIZED);
    }
    return true;
  }
}
