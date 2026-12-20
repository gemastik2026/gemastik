import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";
import { ZodError } from "zod";
import { AppError } from "./errors";
import { isRecord } from "./value";

const BAD_REQUEST_STATUS: number = HttpStatus.BAD_REQUEST;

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
      if (isRecord(body)) {
        response.status(status).json(body);
        return;
      }
      response.status(status).json({
        error: status === BAD_REQUEST_STATUS ? "INVALID_REQUEST" : "HTTP_ERROR",
        message: body,
      });
      return;
    }

    const pg = isRecord(error) ? error : {};
    if (pg["code"] === "23505") {
      const constraint = typeof pg["constraint"] === "string" ? pg["constraint"] : undefined;
      response.status(409).json({
        error: "CONFLICT",
        ...(constraint ? { constraint } : {}),
      });
      return;
    }
    if (pg["code"] === "23503") {
      response.status(409).json({ error: "REFERENCE_CONFLICT" });
      return;
    }
    if (pg["code"] === "23514") {
      response.status(409).json({ error: "INVARIANT_VIOLATION" });
      return;
    }

    console.error("Unhandled API error", error);
    response.status(500).json({ error: "INTERNAL_ERROR" });
  }
}
