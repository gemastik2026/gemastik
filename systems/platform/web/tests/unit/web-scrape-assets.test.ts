import { describe, expect, it, vi } from "vitest";
import { fetchOriginalAsset } from "@/lib/web-scraping/assets";

const policy = {
  allowedDomains: ["files.example.go.id"],
  includePaths: ["/public/*"],
  excludePaths: [],
};
const dnsLookup = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);

describe("original asset acquisition", () => {
  it("pins DNS, revalidates redirects, verifies PDF magic, and hashes bytes", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF");
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: "/public/final.pdf" },
      }))
      .mockResolvedValueOnce(new Response(pdf, {
        headers: { "content-type": "application/pdf" },
      }));
    const asset = await fetchOriginalAsset({
      url: "https://files.example.go.id/public/policy.pdf",
      policy,
      maxBytes: 1024,
      enabledTypes: ["pdf"],
    }, { dnsLookup, fetchImpl });
    expect(asset.finalUrl).toBe("https://files.example.go.id/public/final.pdf");
    expect(asset.mediaType).toBe("application/pdf");
    expect(Buffer.from(asset.bytes).equals(Buffer.from(pdf))).toBe(true);
    expect(asset.rawChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(dnsLookup).toHaveBeenCalledTimes(2);
  });

  it("rejects MIME/magic mismatch", async () => {
    await expect(fetchOriginalAsset({
      url: "https://files.example.go.id/public/image.png",
      policy,
      maxBytes: 1024,
      enabledTypes: ["png"],
    }, {
      dnsLookup,
      fetchImpl: vi.fn(async () => new Response(
        new TextEncoder().encode("<html>not an image</html>"),
        { headers: { "content-type": "image/png" } },
      )),
    })).rejects.toMatchObject({ code: "ASSET_MAGIC_INVALID" });
  });
});
