import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { UserEntity } from "../users/user.entity";
import type { AuthenticatedRequest } from "./auth.guard";

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): UserEntity => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new Error("Authenticated request has no user");
    }
    return request.user;
  },
);
