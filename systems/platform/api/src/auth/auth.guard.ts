import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import type { RequestActor } from "../common/actor";
import { AuthService } from "./auth.service";
import {
  CITIZEN_ALLOWED,
  INTERNAL_ONLY,
  IS_PUBLIC,
} from "./decorators";

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly config: AppConfig;

  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<
      Request & { actor?: RequestActor }
    >();
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const citizenAllowed = this.reflector.getAllAndOverride<boolean>(
      CITIZEN_ALLOWED,
      targets,
    );
    const internalOnly = this.reflector.getAllAndOverride<boolean>(
      INTERNAL_ONLY,
      targets,
    );

    const internalToken =
      request.header("x-internal-token") ??
      (request.header("authorization")?.toLowerCase().startsWith("bearer ")
        ? request.header("authorization")!.slice(7)
        : undefined);
    if (internalToken) {
      if (!AuthService.constantTimeEqual(internalToken, this.config.INTERNAL_API_TOKEN)) {
        throw new AppError(401, "INTERNAL_TOKEN_INVALID");
      }
      request.actor = {
        kind: "internal",
        workerId: request.header("x-worker-id") ?? "internal",
      };
      return true;
    }
    if (internalOnly) throw new AppError(401, "INTERNAL_TOKEN_REQUIRED");

    const sessionToken = readCookie(
      request.header("cookie"),
      this.config.SESSION_COOKIE_NAME,
    );
    const user = await this.auth.resolveActor(sessionToken);
    if (user) {
      if (user.disabled) throw new AppError(403, "ACCOUNT_DISABLED");
      request.actor = user;
      return true;
    }

    if (citizenAllowed) {
      const bindingHash = readCookie(
        request.header("cookie"),
        this.config.CITIZEN_COOKIE_NAME,
      );
      if (bindingHash && (await this.auth.resolveCitizenSession(bindingHash))) {
        request.actor = { kind: "citizen", bindingHash };
        return true;
      }
    }

    if (isPublic) return true;
    throw new AppError(401, "UNAUTHENTICATED");
  }
}
