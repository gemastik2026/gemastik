import { describe, expect, it, vi } from "vitest";
import {
  acceptCanonicalUrl,
  assertUrlAllowed,
  canonicalizeUrl,
} from "@/lib/web-scraping/url-policy";

const publicDns = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
const policy = {
  allowedDomains: ["ppid.bojonegorokab.go.id", "*.cdn.bojonegorokab.go.id"],
  includePaths: ["/berita*"],
  excludePaths: ["/berita/admin*"],
};

describe("web scrape URL policy", () => {
  it("keeps pagination, removes tracking and fragments, and sorts queries", () => {
    expect(canonicalizeUrl(
      "HTTPS://PPID.BOJONEGOROKAB.GO.ID:443/berita?utm_source=x&page=2&b=1#top",
    )).toBe("https://ppid.bojonegorokab.go.id/berita?b=1&page=2");
  });

  it("enforces explicit host, subdomain, path, and port policy", async () => {
    await expect(assertUrlAllowed(
      "https://ppid.bojonegorokab.go.id/berita?page=2",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toMatchObject({ hostname: "ppid.bojonegorokab.go.id" });
    await expect(assertUrlAllowed(
      "https://images.cdn.bojonegorokab.go.id/berita/a.png",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toBeDefined();
    for (const url of [
      "https://evil.example/berita",
      "https://ppid.bojonegorokab.go.id/admin",
      "https://ppid.bojonegorokab.go.id/berita/admin/users",
      "https://ppid.bojonegorokab.go.id:8443/berita",
    ]) await expect(assertUrlAllowed(url, policy, { dnsLookup: publicDns })).rejects.toBeDefined();
  });

  it("rejects every private address and unsafe canonical", async () => {
    for (const address of [
      "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.0.1",
      "169.254.169.254", "::1", "fc00::1", "fe80::1",
    ]) {
      await expect(assertUrlAllowed(
        "https://ppid.bojonegorokab.go.id/berita",
        policy,
        { dnsLookup: vi.fn(async () => [{ address, family: address.includes(":") ? 6 : 4 }]) },
      )).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
    }
    await expect(acceptCanonicalUrl(
      "https://evil.example/article",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toBeNull();
  });
});
