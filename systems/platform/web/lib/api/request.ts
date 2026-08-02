import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { toSafeApiError } from "@/lib/api/idempotency";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export const emptyMutationSchema = z.object({}).strict();
export const uuidSchema = z.uuid();

export function assertSameOriginMutation(request: NextRequest): void {
  const origin = request.headers.get("origin");
  if (!origin) throw new ApiRequestError(400, "ORIGIN_MISSING");
  const allowedOrigin = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;
  let requestOrigin: string;
  try {
    requestOrigin = new URL(origin).origin;
  } catch {
    throw new ApiRequestError(400, "ORIGIN_MISMATCH");
  }
  if (requestOrigin !== allowedOrigin) {
    throw new ApiRequestError(400, "ORIGIN_MISMATCH");
  }
}

export async function readBoundedJson(
  request: NextRequest,
  maxBytes: number,
): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new ApiRequestError(400, "CONTENT_TYPE_UNSUPPORTED");
  }
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new ApiRequestError(400, "REQUEST_BODY_TOO_LARGE");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiRequestError(400, "INVALID_JSON");
  }
}

export function apiErrorResponse(error: unknown): NextResponse {
  if (error instanceof ApiRequestError) {
    return NextResponse.json(
      { error: error.code },
      { status: error.status, headers: PRIVATE_NO_STORE_HEADERS },
    );
  }
  const safe = toSafeApiError(error);
  return NextResponse.json(
    safe.errors
      ? { error: safe.code, errors: safe.errors }
      : { error: safe.code },
    { status: safe.status, headers: PRIVATE_NO_STORE_HEADERS },
  );
}
