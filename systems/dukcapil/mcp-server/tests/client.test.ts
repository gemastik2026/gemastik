import { afterEach, describe, expect, it, vi } from "vitest";
import { InstitutionApiClient } from "../src/institution/client.js";

const token = "dukcapil-integration-token";
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Dukcapil institution API authentication", () => {
  it("uses the authenticated integration catalog paths", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ code: "birth_certificate" }]), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "birth_certificate" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new InstitutionApiClient({ baseUrl: "http://dukcapil.test", token });
    await client.listServices(signal());
    await client.getRequirements("birth_certificate", signal());

    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://dukcapil.test/integration/v1/services");
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "http://dukcapil.test/integration/v1/services/birth_certificate/requirements",
    );
    for (const [, request] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
      const headers = new Headers(request.headers);
      expect(headers.get("X-Integration-Token")).toBe(token);
      expect(headers.get("Authorization")).toBeNull();
    }
  });

  it("sends the integration token using the upstream header contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "submitted", ticket_number: "DUK-2026-0001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await new InstitutionApiClient({ baseUrl: "http://dukcapil.test", token }).submit(
      "birth_certificate",
      { payload: { full_name: "Budi Santoso" }, documents: [] },
      "00000000-0000-4000-8000-000000000001",
      signal(),
    );

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(request.headers);
    expect(headers.get("X-Integration-Token")).toBe(token);
    expect(headers.get("Authorization")).toBeNull();
    expect(headers.get("Idempotency-Key")).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("sends paginated NIK status lookups without a verification code", async () => {
    const page = { items: [], page: 2, page_size: 5, total_items: 6, total_pages: 2 };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(page), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new InstitutionApiClient({ baseUrl: "http://dukcapil.test", token });
    const result = await client.status(
      { nik: "1234567890123456", page: 2, page_size: 5 },
      signal(),
    );
    expect(result).toEqual(page);
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual({
      nik: "1234567890123456",
      page: 2,
      page_size: 5,
    });
    expect(JSON.stringify(request.body)).not.toContain("verification_code");
  });
});
