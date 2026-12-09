import type { Request } from "express";
import { AppError } from "./errors";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function idempotencyKey(request: Request): string {
  const value = request.header("idempotency-key");
  if (!value) throw new AppError(400, "IDEMPOTENCY_KEY_MISSING");
  const trimmed = value.trim();
  if (!UUID_RE.test(trimmed)) {
    throw new AppError(400, "IDEMPOTENCY_KEY_INVALID");
  }
  return trimmed;
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
