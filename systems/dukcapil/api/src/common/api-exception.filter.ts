import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from "@nestjs/common";
import type { Response } from "express";

/**
 * Keeps the FastAPI error envelope (`{"detail": ...}`) that the React admin
 * workspace and the MCP client already parse.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader("Cache-Control", "private, no-store");

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      if (typeof body === "object") {
        if ("detail" in body) {
          response.status(status).json(body);
          return;
        }
        if ("message" in body) {
          const message = status === 404 ? "Not Found" : body.message;
          response.status(status).json({ detail: message });
          return;
        }
        response.status(status).json({ detail: body });
        return;
      }
      response.status(status).json({ detail: body });
      return;
    }

    const candidate = error as { status?: unknown; statusCode?: unknown; message?: unknown };
    const status =
      typeof candidate.status === "number"
        ? candidate.status
        : typeof candidate.statusCode === "number"
          ? candidate.statusCode
          : null;
    if (status !== null && status >= 400 && status < 500) {
      response.status(status).json({
        detail:
          typeof candidate.message === "string" ? candidate.message : "Permintaan tidak valid",
      });
      return;
    }

    console.error("Unhandled Dukcapil API error", error);
    response.status(500).json({ detail: "Internal Server Error" });
  }
}
