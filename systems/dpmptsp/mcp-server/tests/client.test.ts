import { afterEach, describe, expect, it, vi } from "vitest";
import { InstitutionApiClient } from "../src/institution/client";

const token = "dpmptsp-integration-token";
const signal = () => new AbortController().signal;

function isRequestInit(value: unknown): value is RequestInit {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredInit(value: unknown): RequestInit {
  if (!isRequestInit(value)) throw new Error("Request init tidak tersedia");
  return value;
}

function requiredBodyText(init: RequestInit): string {
  if (typeof init.body !== "string") throw new Error("Body permintaan bukan teks");
  return init.body;
}

function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Nilai bukan array");
  return value;
}

function requestInitAt(calls: unknown, index: number): RequestInit {
  return requiredInit(arrayOf(arrayOf(calls)[index])[1]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DPMPTSP institution API authentication", () => {
  it("uses the authenticated integration catalog paths", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ code: "research_clearance" }]), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "research_clearance" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new InstitutionApiClient({ baseUrl: "http://dpmptsp.test", token });
    await client.listServices(signal());
    await client.getRequirements("research_clearance", signal());

    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://dpmptsp.test/integration/v1/services");
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "http://dpmptsp.test/integration/v1/services/research_clearance/requirements",
    );
    const calls: unknown = fetchMock.mock.calls;
    for (const call of arrayOf(calls)) {
      const request = requiredInit(arrayOf(call)[1]);
      const headers = new Headers(request.headers);
      expect(headers.get("X-Integration-Token")).toBe(token);
      expect(headers.get("Authorization")).toBeNull();
    }
  });

  it("sends the integration token using the upstream header contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "submitted", ticket_number: "DPM-2026-0001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await new InstitutionApiClient({ baseUrl: "http://dpmptsp.test", token }).submit(
      "research_clearance",
      { payload: { applicant_name: "Budi Santoso" }, documents: [] },
      "00000000-0000-4000-8000-000000000002",
      new AbortController().signal,
    );

    const request = requestInitAt(fetchMock.mock.calls, 0);
    const headers = new Headers(request.headers);
    expect(headers.get("X-Integration-Token")).toBe(token);
    expect(headers.get("Authorization")).toBeNull();
    expect(headers.get("Idempotency-Key")).toBe("00000000-0000-4000-8000-000000000002");
  });

  it("sends paginated NIK status lookups without a verification code", async () => {
    const page = { items: [], page: 2, page_size: 5, total_items: 6, total_pages: 2 };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(page), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new InstitutionApiClient({ baseUrl: "http://dpmptsp.test", token });
    const result = await client.status(
      { nik: "1234567890123456", page: 2, page_size: 5 },
      signal(),
    );
    expect(result).toEqual(page);
    const request = requestInitAt(fetchMock.mock.calls, 0);
    const body = requiredBodyText(request);
    const parsed: unknown = JSON.parse(body);
    expect(parsed).toEqual({
      nik: "1234567890123456",
      page: 2,
      page_size: 5,
    });
    expect(body).not.toContain("verification_code");
  });
});
