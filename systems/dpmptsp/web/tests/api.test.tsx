import { afterEach, describe, expect, it, vi } from "vitest";
import { submitApplication } from "../src/api";

describe("DPMPTSP API client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retains JSON headers when a request adds an idempotency header", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ticket_number: "DPM-2026-TEST", verification_code: "test-code" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await submitApplication("advertisement_permit", {
      payload: { applicant_name: "Budi Santoso" },
      documents: [],
    });

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(request.headers).toEqual(expect.objectContaining({
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": expect.any(String),
    }));
  });
});
