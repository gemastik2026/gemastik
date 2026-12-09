import { describe, expect, it, vi } from "vitest";
import { SCRAPE_JOB_POLICY } from "@/lib/web-scraping/job-schema";
import { clampOptionsForExecution, validatePublicJobUrl } from "@/lib/web-scraping/job-policy";

const { dnsLookup } = vi.hoisted(() => ({ dnsLookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ default: { lookup: dnsLookup }, lookup: dnsLookup }));

const validScrapeOptions = {
  additionalFormats: [],
  onlyMainContent: true,
  includeSelectors: [],
  excludeSelectors: [],
  waitMs: 0,
  timeoutMs: 30_000,
  mobile: false,
  blockAds: true,
  parsePdf: true,
  attributes: [],
};

const publicDns = [{ address: "8.8.8.8", family: 4 }];

describe("validatePublicJobUrl", () => {
  it("canonicalizes an allowed public URL and returns a URL", async () => {
    dnsLookup.mockResolvedValue(publicDns);
    const url = await validatePublicJobUrl(
      "HTTPS://ppid.bojonegorokab.go.id:443/berita?utm_source=x&page=2#top",
      { allowedHosts: ["ppid.bojonegorokab.go.id"] },
    );
    expect(url).toBeInstanceOf(URL);
    expect(url.toString()).toBe("https://ppid.bojonegorokab.go.id/berita?page=2");
  });

  it("honours wildcard allowed hosts", async () => {
    dnsLookup.mockResolvedValue(publicDns);
    await expect(
      validatePublicJobUrl("https://images.cdn.bojonegorokab.go.id/berita/a.png", {
        allowedHosts: ["*.cdn.bojonegorokab.go.id"],
      }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("accepts any public host when the allowlist is empty", async () => {
    dnsLookup.mockResolvedValue(publicDns);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", { allowedHosts: [] }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      validatePublicJobUrl("https://other-public-host.example/berita", { allowedHosts: [] }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("still rejects private addresses when the allowlist is empty", async () => {
    dnsLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", { allowedHosts: [] }),
    ).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
    dnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", { allowedHosts: [] }),
    ).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
  });

  it("still rejects unresolvable hosts when the allowlist is empty", async () => {
    dnsLookup.mockResolvedValue([]);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", { allowedHosts: [] }),
    ).rejects.toMatchObject({ code: "URL_DNS" });
  });

  it("rejects non-HTTP protocols before any network lookup", async () => {
    dnsLookup.mockReset();
    await expect(
      validatePublicJobUrl("ftp://ppid.bojonegorokab.go.id/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_PROTOCOL" });
    expect(dnsLookup).not.toHaveBeenCalled();
  });

  it("rejects hosts outside the allowlist", async () => {
    dnsLookup.mockResolvedValue(publicDns);
    await expect(
      validatePublicJobUrl("https://evil.example/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_DOMAIN" });
  });

  it("rejects credentials, custom ports, and non-public addresses", async () => {
    dnsLookup.mockResolvedValue(publicDns);
    await expect(
      validatePublicJobUrl("https://user:pass@ppid.bojonegorokab.go.id/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_CREDENTIALS" });
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id:8443/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_PORT" });
    dnsLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
  });

  it("rejects an unresolvable hostname", async () => {
    dnsLookup.mockResolvedValue([]);
    await expect(
      validatePublicJobUrl("https://ppid.bojonegorokab.go.id/berita", {
        allowedHosts: ["ppid.bojonegorokab.go.id"],
      }),
    ).rejects.toMatchObject({ code: "URL_DNS" });
  });
});

describe("clampOptionsForExecution", () => {
  it("reduces oversized scrape options to policy limits", () => {
    const clamped = clampOptionsForExecution({
      ...validScrapeOptions,
      waitMs: 99_999,
      timeoutMs: 999_999,
      additionalFormats: [
        "html",
        "rawHtml",
        "links",
        "images",
        "screenshot",
        "attributes",
        "metadata",
      ],
      includeSelectors: Array.from({ length: 200 }, (_, i) => `.sel-${i}`),
      excludeSelectors: Array.from({ length: 200 }, (_, i) => `.ex-${i}`),
      attributes: Array.from({ length: 100 }, (_, i) => ({
        selector: `.a-${i}`,
        attribute: "text",
      })),
    });
    expect(clamped.waitMs).toBe(SCRAPE_JOB_POLICY.waitMs.max);
    expect(clamped.timeoutMs).toBe(SCRAPE_JOB_POLICY.timeoutMs.max);
    expect(clamped.additionalFormats.length).toBeLessThanOrEqual(8);
    expect(clamped.includeSelectors).toHaveLength(SCRAPE_JOB_POLICY.selectors.maxItems);
    expect(clamped.excludeSelectors).toHaveLength(SCRAPE_JOB_POLICY.selectors.maxItems);
    expect(clamped.attributes).toHaveLength(SCRAPE_JOB_POLICY.attributes.maxItems);
  });

  it("reduces oversized crawl options including the nested scrape", () => {
    const clamped = clampOptionsForExecution({
      includePaths: Array.from({ length: 300 }, (_, i) => `/path-${i}`),
      excludePaths: Array.from({ length: 300 }, (_, i) => `/ex-${i}`),
      maxPathDepth: 99,
      maxDiscoveryDepth: 99,
      limit: 99_999,
      sitemap: "include",
      ignoreQueryParameters: false,
      allowedSubdomains: Array.from({ length: 100 }, (_, i) => `sub-${i}.example.go.id`),
      scrape: {
        ...validScrapeOptions,
        timeoutMs: 999_999,
        includeSelectors: Array.from({ length: 100 }, (_, i) => `.n-${i}`),
      },
    });
    expect(clamped.includePaths).toHaveLength(SCRAPE_JOB_POLICY.paths.maxItems);
    expect(clamped.excludePaths).toHaveLength(SCRAPE_JOB_POLICY.paths.maxItems);
    expect(clamped.maxPathDepth).toBe(SCRAPE_JOB_POLICY.depth.max);
    expect(clamped.maxDiscoveryDepth).toBe(SCRAPE_JOB_POLICY.depth.max);
    expect(clamped.limit).toBe(SCRAPE_JOB_POLICY.crawlLimit.max);
    expect(clamped.allowedSubdomains).toHaveLength(SCRAPE_JOB_POLICY.allowedSubdomains.maxItems);
    expect(clamped.scrape.timeoutMs).toBe(SCRAPE_JOB_POLICY.timeoutMs.max);
    expect(clamped.scrape.includeSelectors).toHaveLength(SCRAPE_JOB_POLICY.selectors.maxItems);
  });

  it("reduces oversized map options to policy limits", () => {
    const clamped = clampOptionsForExecution({
      search: "x".repeat(300),
      sitemap: "include",
      includeSubdomains: false,
      limit: 999_999,
      timeoutMs: 999_999,
    });
    expect(clamped.limit).toBe(SCRAPE_JOB_POLICY.mapLimit.max);
    expect(clamped.timeoutMs).toBe(SCRAPE_JOB_POLICY.timeoutMs.max);
  });

  it("never expands values already within policy bounds", () => {
    expect(clampOptionsForExecution(validScrapeOptions).waitMs).toBe(0);
    expect(clampOptionsForExecution({ ...validScrapeOptions, timeoutMs: 1_000 }).timeoutMs).toBe(
      1_000,
    );
    expect(
      clampOptionsForExecution({
        ...validScrapeOptions,
        includeSelectors: [".a", ".b"],
      }).includeSelectors,
    ).toEqual([".a", ".b"]);

    expect(
      clampOptionsForExecution({
        includePaths: [],
        excludePaths: [],
        maxPathDepth: 0,
        maxDiscoveryDepth: 0,
        limit: 1,
        sitemap: "include",
        ignoreQueryParameters: false,
        allowedSubdomains: [],
        scrape: validScrapeOptions,
      }),
    ).toMatchObject({ maxPathDepth: 0, maxDiscoveryDepth: 0, limit: 1 });

    expect(
      clampOptionsForExecution({
        search: "",
        sitemap: "skip",
        includeSubdomains: false,
        limit: 1,
        timeoutMs: 1_000,
      }),
    ).toMatchObject({ limit: 1, timeoutMs: 1_000 });
  });

  it("clamps selector strings to the max selector length", () => {
    const clamped = clampOptionsForExecution({
      ...validScrapeOptions,
      includeSelectors: ["a".repeat(500)],
    });
    expect(clamped.includeSelectors[0]).toHaveLength(SCRAPE_JOB_POLICY.selectors.maxLength);
  });

  it("returns a fresh object and never mutates the retained input", () => {
    const input = {
      ...validScrapeOptions,
      waitMs: 99_999,
      includeSelectors: Array.from({ length: 200 }, (_, i) => `.sel-${i}`),
    };
    const clamped = clampOptionsForExecution(input);
    expect(clamped).not.toBe(input);
    expect(input.waitMs).toBe(99_999);
    expect(input.includeSelectors).toHaveLength(200);
  });
});
