import { afterEach, describe, expect, it, vi } from "vitest";
import { InstitutionApiClient } from "../src/institution/client.js";

const token = "dukcapil-integration-token";
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Dukcapil institution API authentication", () => {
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
});
