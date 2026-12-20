import type { Request } from "express";
import type { AdminUserEntity } from "../applications/admin-user.entity";

export type AuthenticatedRequest = Request & { admin?: AdminUserEntity | undefined };
