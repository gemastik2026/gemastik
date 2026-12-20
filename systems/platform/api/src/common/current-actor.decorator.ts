import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { RequestActor } from "./actor";

export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestActor | undefined => {
    const request = context
      .switchToHttp()
      .getRequest<Request & { actor?: RequestActor | undefined }>();
    return request.actor;
  },
);
