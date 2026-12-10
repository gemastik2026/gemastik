import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";
import type { AdminUserEntity } from "../applications/admin-user.entity";
import type { AuthenticatedRequest } from "./authenticated-request";
import { AuthService } from "./auth.service";
import { readCookie } from "./security";

@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = readCookie(request.header("cookie"), "access_token");
    const admin = await this.auth.resolveToken(token);
    if (!admin) {
      throw new HttpException(
        { detail: "Sesi tidak valid atau telah berakhir" },
        HttpStatus.UNAUTHORIZED,
      );
    }
    request.admin = admin;
    return true;
  }
}

export function currentAdmin(request: Request): AdminUserEntity {
  const admin = (request as AuthenticatedRequest).admin;
  if (!admin) {
    throw new HttpException(
      { detail: "Sesi tidak valid atau telah berakhir" },
      HttpStatus.UNAUTHORIZED,
    );
  }
  return admin;
}
