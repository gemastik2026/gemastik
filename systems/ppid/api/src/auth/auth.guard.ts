import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { PpidHttpError } from "../common/errors";
import type { UserEntity } from "../users/user.entity";
import { AuthService } from "./auth.service";

export type AuthenticatedRequest = Request & { user?: UserEntity | undefined };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = (request.cookies as Record<string, string | undefined> | undefined)?.[
      "access_token"
    ];
    const user = await this.auth.resolveToken(token);
    if (!user) throw new PpidHttpError(401, "Sesi tidak valid atau telah berakhir");
    request.user = user;
    return true;
  }
}
