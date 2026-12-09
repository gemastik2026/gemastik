import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";
import { ZodError } from "zod";
import { AppError } from "./errors";

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader("Cache-Control", "private, no-store");

    if (error instanceof AppError) {
      response.status(error.status).json({
        error: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      });
      return;
    }

    if (error instanceof ZodError) {
      response.status(400).json({
        error: "INVALID_REQUEST_BODY",
        errors: error.issues.map((issue) => ({
          field: issue.path.length > 0 ? issue.path.join(".") : "_root",
          message: issue.message,
        })),
      });
      return;
    }

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      if (typeof body === "object" && body !== null) {
        response.status(status).json(body);
        return;
      }
      response.status(status).json({
        error: status === HttpStatus.BAD_REQUEST ? "INVALID_REQUEST" : "HTTP_ERROR",
        message: body,
      });
      return;
    }

    const pg = error as { code?: string; constraint?: string; detail?: string };
    if (pg?.code === "23505") {
      response.status(409).json({
        error: "CONFLICT",
        ...(pg.constraint ? { constraint: pg.constraint } : {}),
      });
      return;
    }
    if (pg?.code === "23503") {
      response.status(409).json({ error: "REFERENCE_CONFLICT" });
      return;
    }
    if (pg?.code === "23514") {
      response.status(409).json({ error: "INVARIANT_VIOLATION" });
      return;
    }

    // Never leak internal messages or stack traces to clients.
    // eslint-disable-next-line no-console
    console.error("Unhandled API error", error);
    response.status(500).json({ error: "INTERNAL_ERROR" });
  }
}
