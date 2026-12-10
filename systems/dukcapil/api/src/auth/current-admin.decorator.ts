import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { AdminUser } from "../database/entities";
import type { AdminRequest } from "./session.guard";

export const CurrentAdmin = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AdminUser => {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    if (!request.admin) throw new Error("CurrentAdmin requires SessionGuard");
    return request.admin;
  },
);
