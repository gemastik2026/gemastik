import { CanActivate, ExecutionContext, HttpException, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { AdminUser } from "../database/entities";
import { AuthService } from "./auth.service";

export type AdminRequest = Request & { admin?: AdminUser | undefined };

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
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
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const token = readCookie(request.header("cookie"), "access_token");
    const admin = await this.auth.resolveAdmin(token);
    if (!admin) {
      throw new HttpException("Sesi tidak valid atau telah berakhir", 401);
    }
    request.admin = admin;
    return true;
  }
}
