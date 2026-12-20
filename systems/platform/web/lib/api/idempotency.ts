import { ZodError } from "zod";
import { idempotencyKeySchema } from "@/lib/web-scraping/job-schema";

export class IdempotencyKeyMissingError extends Error {
  readonly code = "IDEMPOTENCY_KEY_MISSING";

  constructor() {
    super("Idempotency-Key header is required.");
    this.name = "IdempotencyKeyMissingError";
  }
}

export class IdempotencyKeyInvalidError extends Error {
  readonly code = "IDEMPOTENCY_KEY_INVALID";

  constructor() {
    super("Idempotency-Key must be a UUID.");
    this.name = "IdempotencyKeyInvalidError";
  }
}

export function parseIdempotencyKey(headers: Headers): string {
  const value = headers.get("idempotency-key");
  if (value === null) throw new IdempotencyKeyMissingError();
  const parsed = idempotencyKeySchema.safeParse(value.trim());
  if (!parsed.success) throw new IdempotencyKeyInvalidError();
  return parsed.data;
}

export type SafeApiError = {
  status: number;
  code: string;
  errors?: Array<{ field: string; message: string }> | undefined;
};

const WEB_SCRAPE_STATUS: Record<string, number | undefined> = {
  WEB_SCRAPE_JOB_NOT_FOUND: 404,
  WEB_SCRAPE_IDEMPOTENCY_CONFLICT: 409,
  WEB_SCRAPE_REVIEW_STATE_INVALID: 409,
  WEB_SCRAPE_RETRY_STATE_INVALID: 409,
  WEB_SCRAPE_CANCEL_STATE_INVALID: 409,
  WEB_SCRAPE_FAIL_STATE_INVALID: 409,
  WEB_SCRAPE_DELETE_STATE_INVALID: 409,
  WEB_SCRAPE_PURGE_STATE_INVALID: 409,
  WEB_SCRAPE_PURGE_NOT_ELIGIBLE: 409,
  WEB_SCRAPE_PAYLOAD_INVALID: 400,
  WEB_SCRAPE_OPERATION_INVALID: 400,
  WEB_SCRAPE_URL_INVALID: 400,
  WEB_SCRAPE_LEASE_INVALID: 409,
  WEB_SCRAPE_REVIEW_BATCH_INVALID: 400,
  WEB_SCRAPE_REVIEW_DECISION_INVALID: 400,
  WEB_SCRAPE_REVIEW_SELECTION_INVALID: 400,
  WEB_SCRAPE_MAP_SELECTION_INVALID: 400,
  WEB_SCRAPE_RPC_FAILED: 500,
  KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT: 409,
  KNOWLEDGE_PUBLICATION_IN_PROGRESS: 409,
  KNOWLEDGE_PUBLICATION_ALREADY_SERVING: 409,
};

function errorCode(error: unknown): string | null {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  if (error instanceof Error) return error.message;
  return null;
}

export function toSafeApiError(error: unknown): SafeApiError {
  if (error instanceof IdempotencyKeyMissingError || error instanceof IdempotencyKeyInvalidError) {
    return { status: 400, code: error.code };
  }
  if (error instanceof ZodError) {
    return {
      status: 400,
      code: "INVALID_REQUEST_BODY",
      errors: error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join(".") : "_root",
        message: issue.message,
      })),
    };
  }
  const code = errorCode(error);
  if (!code) return { status: 500, code: "INTERNAL_ERROR" };
  if (code === "institution admin required")
    return { status: 403, code: "INSTITUTION_ADMIN_REQUIRED" };
  const known = WEB_SCRAPE_STATUS[code];
  if (known !== undefined) return { status: known, code };
  if (/WEB_SCRAPE_[A-Z_]+_STATE_INVALID/.test(code)) return { status: 409, code };
  if (
    code.startsWith("WEB_SCRAPE_") ||
    code.startsWith("IDEMPOTENCY_") ||
    code.startsWith("URL_")
  ) {
    return { status: 400, code };
  }
  return { status: 500, code: "INTERNAL_ERROR" };
}
