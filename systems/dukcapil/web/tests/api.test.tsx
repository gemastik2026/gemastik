import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decideApplication,
  downloadApplicationDocument,
  listApplications,
  login,
} from "../src/api";

describe("Dukcapil admin API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the HttpOnly session cookie and sends no officer or integration token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ items: [], total: 0, page: 1, page_size: 25 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await listApplications({ page: 1, pageSize: 25 });

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(request.credentials).toBe("include");
    expect(JSON.stringify(request.headers)).not.toContain("Officer");
    expect(JSON.stringify(request.headers)).not.toContain("Integration");
  });

  it("sends login and decision mutations with same-origin credentials", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: "admin-1", username: "petugas" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ticket_number: "DKP-2026-TEST" }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await login("petugas", "rahasia");
    await decideApplication("DKP-2026-TEST", "approved", "Berkas lengkap");

    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).credentials).toBe("include");
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).credentials).toBe("include");
    expect(JSON.stringify(fetchMock.mock.calls[1]?.[1])).not.toContain("X-Officer-Token");
  });

  it("downloads an application document with the HttpOnly session cookie", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 200, blob: async () => new Blob(["pdf"]) });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:document");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    await downloadApplicationDocument("DKP-2026-TEST", "doc-1", "surat-lahir.pdf");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/applications/DKP-2026-TEST/documents/doc-1",
      { method: "GET", credentials: "include", headers: { Accept: "application/octet-stream" } },
    );
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it("surfaces an unauthorized download response as an ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ detail: "Sesi tidak valid" }),
      }),
    );

    await expect(
      downloadApplicationDocument("DKP-2026-TEST", "doc-1", "surat-lahir.pdf"),
    ).rejects.toMatchObject({ status: 401 });
  });
});
