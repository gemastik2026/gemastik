import { describe, expect, it } from "vitest";
import {
  IdempotencyKeyInvalidError,
  IdempotencyKeyMissingError,
  parseIdempotencyKey,
  toSafeApiError,
} from "@/lib/api/idempotency";
import { mapSelectionSchema } from "@/lib/web-scraping/job-schema";

describe("parseIdempotencyKey", () => {
  it("returns a strict UUID from the Idempotency-Key header", () => {
    const key = "00000000-0000-4000-8000-000000000001";
    expect(parseIdempotencyKey(new Headers({ "Idempotency-Key": key }))).toBe(key);
  });

  it("reads the header case-insensitively", () => {
    const key = "00000000-0000-4000-8000-000000000002";
    expect(parseIdempotencyKey(new Headers({ "idempotency-key": key }))).toBe(key);
  });

  it("throws a stable missing error when no header is present", () => {
    expect(() => parseIdempotencyKey(new Headers())).toThrow(IdempotencyKeyMissingError);
  });

  it("throws a stable invalid error for a non-UUID value", () => {
    expect(() => parseIdempotencyKey(new Headers({ "Idempotency-Key": "not-a-uuid" }))).toThrow(
      IdempotencyKeyInvalidError,
    );
    expect(() => parseIdempotencyKey(new Headers({ "Idempotency-Key": "" }))).toThrow(
      IdempotencyKeyInvalidError,
    );
  });

  it("trims surrounding whitespace before validation", () => {
    const key = "00000000-0000-4000-8000-000000000003";
    expect(parseIdempotencyKey(new Headers({ "Idempotency-Key": `  ${key}  ` }))).toBe(key);
  });
});

describe("toSafeApiError", () => {
  it("maps idempotency-key errors to 400", () => {
    expect(toSafeApiError(new IdempotencyKeyMissingError())).toMatchObject({
      status: 400,
      code: "IDEMPOTENCY_KEY_MISSING",
    });
    expect(toSafeApiError(new IdempotencyKeyInvalidError())).toMatchObject({
      status: 400,
      code: "IDEMPOTENCY_KEY_INVALID",
    });
  });

  it("maps a stable RPC not-found code to 404", () => {
    expect(
      toSafeApiError(
        Object.assign(new Error("WEB_SCRAPE_JOB_NOT_FOUND"), {
          code: "WEB_SCRAPE_JOB_NOT_FOUND",
        }),
      ),
    ).toMatchObject({ status: 404, code: "WEB_SCRAPE_JOB_NOT_FOUND" });
  });

  it("maps an idempotency conflict to 409", () => {
    expect(
      toSafeApiError(
        Object.assign(new Error("WEB_SCRAPE_IDEMPOTENCY_CONFLICT"), {
          code: "WEB_SCRAPE_IDEMPOTENCY_CONFLICT",
        }),
      ),
    ).toMatchObject({ status: 409, code: "WEB_SCRAPE_IDEMPOTENCY_CONFLICT" });
  });

  it("maps state-invalid and admin-required codes to 409/403", () => {
    expect(
      toSafeApiError(
        Object.assign(new Error("WEB_SCRAPE_RETRY_STATE_INVALID"), {
          code: "WEB_SCRAPE_RETRY_STATE_INVALID",
        }),
      ),
    ).toMatchObject({ status: 409 });
    expect(
      toSafeApiError(
        Object.assign(new Error("institution admin required"), {
          code: "institution admin required",
        }),
      ),
    ).toMatchObject({ status: 403 });
  });

  it("never leaks a raw upstream message for unknown failures", () => {
    const mapped = toSafeApiError(new Error("secret upstream stack: 502 bad gateway"));
    expect(mapped.status).toBe(500);
    expect(mapped.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(mapped)).not.toContain("secret upstream stack");
  });

  it("maps a ZodError payload rejection to 400 INVALID_REQUEST_BODY with issue-derived field errors", () => {
    let error: unknown;
    try {
      mapSelectionSchema.parse({ resultIds: ["not-a-uuid", "not-a-uuid"] });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeDefined();
    const mapped = toSafeApiError(error);
    expect(mapped.status).toBe(400);
    expect(mapped.code).toBe("INVALID_REQUEST_BODY");
    expect(mapped.errors?.length ?? 0).toBeGreaterThan(0);
    expect(JSON.stringify(mapped)).toContain("resultIds");
  });
});
