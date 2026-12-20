import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";
import { QueryFailedError } from "typeorm";
import { PpidHttpError } from "./errors";

const DATABASE_UNAVAILABLE = "Layanan sementara tidak tersedia. Silakan coba lagi.";

function multerDetail(error: {
  code?: string | undefined;
  message?: string | undefined;
}): PpidHttpError | null {
  if (error.code === "LIMIT_FILE_SIZE") {
    return new PpidHttpError(413, "Ukuran berkas melebihi batas");
  }
  if (error.code === "LIMIT_UNEXPECTED_FILE") {
    return new PpidHttpError(422, "Field berkas tidak valid");
  }
  if (error.code?.startsWith("LIMIT_")) {
    return new PpidHttpError(422, "Unggahan berkas tidak valid");
  }
  return null;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (error instanceof PpidHttpError) {
      for (const [key, value] of Object.entries(error.headers ?? {})) {
        response.setHeader(key, value);
      }
      response.status(error.status).json({ detail: error.detail });
      return;
    }

    const multer = multerDetail(
      error as { code?: string | undefined; message?: string | undefined },
    );
    if (multer) {
      response.status(multer.status).json({ detail: multer.detail });
      return;
    }

    if (error instanceof QueryFailedError) {
      response.status(503).json({ detail: DATABASE_UNAVAILABLE });
      return;
    }

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();

      if (typeof body === "object") {
        const record = body as Record<string, unknown>;
        if (record["detail"] !== undefined) {
          response.status(status).json({ detail: record["detail"] });
          return;
        }
        if (Array.isArray(record["message"])) {
          response.status(status).json({
            detail: record["message"].map((message) => ({ msg: String(message) })),
          });
          return;
        }
        if (typeof record["message"] === "string") {
          response.status(status).json({ detail: record["message"] });
          return;
        }
      }

      response
        .status(status)
        .json({ detail: typeof body === "string" ? body : "Permintaan gagal" });
      return;
    }

    if (
      error instanceof SyntaxError ||
      (typeof error === "object" &&
        error !== null &&
        (error as { type?: string | undefined }).type === "entity.parse.failed")
    ) {
      response.status(422).json({ detail: "Invalid JSON body" });
      return;
    }
    const status =
      typeof error === "object" && error !== null && "status" in error
        ? Number((error as { status?: unknown | undefined }).status)
        : NaN;
    if (status === 400) {
      response.status(422).json({ detail: "Invalid request body" });
      return;
    }

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      detail: "Terjadi kesalahan pada layanan. Silakan coba lagi.",
    });
  }
}
