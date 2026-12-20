import { describe, expect, it, vi } from "vitest";
import { createPinnedLookup, fetchPublicDocument } from "@/lib/knowledge/url-policy";

const html = new TextEncoder().encode("<main>Dokumen publik</main>");
function response(body = html, init: ResponseInit = {}) {
  return new Response(body, { status: 200, headers: { "content-type": "text/html" }, ...init });
}
function depsWithDns(address: string) {
  return {
    dnsLookup: vi.fn().mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }]),
    fetchImpl: vi.fn().mockResolvedValue(response()),
  };
}

describe("fetchPublicDocument", () => {
  it("returns the callback shape requested by current and legacy connectors", () => {
    const lookup = createPinnedLookup("203.0.113.9", 4) as unknown as (
      hostname: string,
      options: { all?: boolean | undefined },
      callback: (...args: unknown[]) => void,
    ) => void;
    const all = vi.fn();
    const scalar = vi.fn();
    lookup("example.test", { all: true }, all);
    lookup("example.test", {}, scalar);
    expect(all).toHaveBeenCalledWith(null, [{ address: "203.0.113.9", family: 4 }]);
    expect(scalar).toHaveBeenCalledWith(null, "203.0.113.9", 4);
  });
  it("rejects a non-HTTP URL before any network request", async () => {
    await expect(
      fetchPublicDocument("ftp://example.go.id/sop", depsWithDns("8.8.8.8")),
    ).rejects.toMatchObject({ code: "URL_PROTOCOL" });
  });
  it("rejects every blocked IPv4 and IPv6 range", async () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.4",
      "172.16.0.4",
      "192.168.1.4",
      "169.254.169.254",
      "::1",
      "fc00::1",
      "fe80::1",
    ])
      await expect(
        fetchPublicDocument("https://example.go.id", depsWithDns(address)),
      ).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
  });
  it("validates each redirect target and stops after three redirects", async () => {
    const dnsLookup = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(response(undefined, { status: 302, headers: { location: "/next" } }));
    await expect(
      fetchPublicDocument("https://example.go.id", { dnsLookup, fetchImpl }),
    ).rejects.toMatchObject({ code: "URL_REDIRECT_LIMIT" });
    expect(dnsLookup).toHaveBeenCalledTimes(4);
  });
  it("resolves DNS for the initial URL and every allowed redirect", async () => {
    const dnsSpy = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(undefined, { status: 302, headers: { location: "/one" } }))
      .mockResolvedValueOnce(response(undefined, { status: 303, headers: { location: "/two" } }))
      .mockResolvedValueOnce(response());
    await expect(
      fetchPublicDocument("https://example.go.id", { dnsLookup: dnsSpy, fetchImpl }),
    ).resolves.toMatchObject({ finalUrl: "https://example.go.id/two", contentType: "text/html" });
    expect(dnsSpy).toHaveBeenCalledTimes(3);
  });
  it("rejects an oversized declared body and unsupported content types", async () => {
    await expect(
      fetchPublicDocument("https://example.go.id", {
        ...depsWithDns("8.8.8.8"),
        fetchImpl: vi.fn().mockResolvedValue(
          response(undefined, {
            headers: {
              "content-type": "text/plain",
              "content-length": String(10 * 1024 * 1024 + 1),
            },
          }),
        ),
      }),
    ).rejects.toMatchObject({ code: "URL_TOO_LARGE" });
    await expect(
      fetchPublicDocument("https://example.go.id", {
        ...depsWithDns("8.8.8.8"),
        fetchImpl: vi
          .fn()
          .mockResolvedValue(
            response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }),
          ),
      }),
    ).rejects.toMatchObject({ code: "URL_CONTENT_TYPE" });
  });
  it("closes the pinned dispatcher when fetch fails", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    await expect(
      fetchPublicDocument("https://example.go.id", {
        dnsLookup: vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]),
        fetchImpl: vi.fn().mockRejectedValue(new Error("TLS failed")),
        createDispatcher: () => ({ close }),
      }),
    ).rejects.toThrow("TLS failed");
    expect(close).toHaveBeenCalledOnce();
  });
});
