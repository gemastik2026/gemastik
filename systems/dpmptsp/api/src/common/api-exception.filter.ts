import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      if (typeof body === "string") {
        response.status(status).json({ detail: body });
        return;
      }
      if (typeof body === "object") {
        if ("detail" in body) {
          response.status(status).json(body);
          return;
        }
        const message = (body as { message?: unknown | undefined }).message;
        response.status(status).json({
          detail:
            status === 404
              ? "Not Found"
              : Array.isArray(message)
                ? message
                : typeof message === "string"
                  ? message
                  : "Permintaan belum dapat diproses",
        });
        return;
      }
      response.status(status).json({ detail: "Permintaan belum dapat diproses" });
      return;
    }

    console.error("Unhandled DPMPTSP API error", error);
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ detail: "Internal Server Error" });
  }
}
