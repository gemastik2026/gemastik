import { afterEach, describe, expect, it, vi } from "vitest";
import { decideApplication, listOfficerApplications, submitApplication } from "../src/api";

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

  it("sends the officer token in the header required by the API", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [],
    });
    vi.stubGlobal("fetch", fetchMock);

    await listOfficerApplications("officer-secret");

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(request.headers).toEqual(expect.objectContaining({
      "X-Officer-Token": "officer-secret",
    }));
    expect(request.headers).not.toHaveProperty("Authorization");
  });

  it("sends the officer token when recording a decision", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ticket_number: "DPM-2026-TEST" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await decideApplication("officer-secret", "DPM-2026-TEST", "approved", "Berkas lengkap");

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(request.headers).toEqual(expect.objectContaining({
      "X-Officer-Token": "officer-secret",
    }));
  });
});
