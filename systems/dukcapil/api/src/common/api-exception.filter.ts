import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from "@nestjs/common";
import type { Response } from "express";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader("Cache-Control", "private, no-store");

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      if (isRecord(body)) {
        if ("detail" in body) {
          response.status(status).json(body);
          return;
        }
        if ("message" in body) {
          const message = status === 404 ? "Not Found" : body["message"];
          response.status(status).json({ detail: message });
          return;
        }
        response.status(status).json({ detail: body });
        return;
      }
      response.status(status).json({ detail: body });
      return;
    }

    if (isRecord(error)) {
      const status =
        typeof error["status"] === "number"
          ? error["status"]
          : typeof error["statusCode"] === "number"
            ? error["statusCode"]
            : null;
      if (status !== null && status >= 400 && status < 500) {
        response.status(status).json({
          detail:
            typeof error["message"] === "string" ? error["message"] : "Permintaan tidak valid",
        });
        return;
      }
    }

    console.error("Unhandled Dukcapil API error", error);
    response.status(500).json({ detail: "Internal Server Error" });
  }
}
