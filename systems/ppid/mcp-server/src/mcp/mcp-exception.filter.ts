import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from "@nestjs/common";
import type { Response } from "express";
import { McpHttpError } from "./mcp-http-error.js";

@Catch()
export class McpExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;

    if (error instanceof McpHttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const message =
        typeof body === "string"
          ? body
          : typeof body === "object" && "message" in body
            ? String(body.message)
            : "Internal server error";
      response.status(status).json({ error: message });
      return;
    }

    response.status(500).json({ error: "Internal server error" });
  }
}
