import { afterEach, describe, expect, it, vi } from "vitest";
import { decideApplication, listApplications, login } from "../src/api";

describe("Dukcapil admin API client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the HttpOnly session cookie and sends no officer or integration token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [], total: 0, page: 1, page_size: 25 }) });
    vi.stubGlobal("fetch", fetchMock);

    await listApplications({ page: 1, pageSize: 25 });

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(request.credentials).toBe("include");
    expect(JSON.stringify(request.headers)).not.toContain("Officer");
    expect(JSON.stringify(request.headers)).not.toContain("Integration");
  });

  it("sends login and decision mutations with same-origin credentials", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: "admin-1", username: "petugas" }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ticket_number: "DKP-2026-TEST" }) });
    vi.stubGlobal("fetch", fetchMock);

    await login("petugas", "rahasia");
    await decideApplication("DKP-2026-TEST", "approved", "Berkas lengkap");

    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).credentials).toBe("include");
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).credentials).toBe("include");
    expect(JSON.stringify(fetchMock.mock.calls[1]?.[1])).not.toContain("X-Officer-Token");
  });
});
