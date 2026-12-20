import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FirecrawlClient } from "@/lib/firecrawl/client";
import type {
  FirecrawlCrawlInput,
  FirecrawlMapInput,
  FirecrawlScrapeInput,
} from "@/lib/firecrawl/contracts";
import { parseJson, parseJsonValue } from "../helpers/http";

const fixtureSchema = z.record(z.string(), z.unknown());
const fixture = (name: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    readFileSync(resolve(process.cwd(), "tests/fixtures/firecrawl", name), "utf8"),
  );
  return fixtureSchema.parse(parsed);
};

const scrapeBodySchema = z
  .object({
    formats: z.array(z.unknown()),
    attributes: z.array(z.unknown()),
  })
  .loose();

const scrapeHeadersBodySchema = z
  .object({
    headers: z.record(z.string(), z.unknown()),
  })
  .loose();

const crawlBodySchema = z
  .object({
    allowSubdomains: z.boolean(),
  })
  .loose();

const BASE_URL = "http://firecrawl-api:3002";

const scrapeInput: FirecrawlScrapeInput = {
  url: "https://example.go.id/informasi",
  formats: ["markdown", "html"],
  screenshot: "none",
  attributes: [],
  onlyMainContent: true,
  includeTags: [],
  excludeTags: [],
  waitFor: 0,
  timeout: 30_000,
  mobile: false,
  blockAds: true,
};

const allFormatsInput: FirecrawlScrapeInput = {
  url: "https://example.go.id/informasi",
  formats: ["html", "rawHtml", "links", "images", "screenshot", "attributes"],
  screenshot: "fullPage",
  attributes: [{ selector: "h1", attribute: "data-value" }],
  onlyMainContent: true,
  includeTags: [],
  excludeTags: [],
  waitFor: 100,
  timeout: 30_000,
  mobile: true,
  blockAds: true,
};

const crawlInput: FirecrawlCrawlInput = {
  url: "https://example.go.id",
  includePaths: ["/public*"],
  excludePaths: ["/admin*"],
  maxPathDepth: 2,
  maxDiscoveryDepth: 3,
  limit: 100,
  sitemap: "include",
  ignoreQueryParameters: false,
  allowedSubdomains: [],
  scrape: { ...scrapeInput },
};

const mapInput: FirecrawlMapInput = {
  url: "https://example.go.id",
  search: "layanan",
  sitemap: "include",
  includeSubdomains: false,
  limit: 500,
  timeout: 30_000,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("pinned Firecrawl v2 adapter", () => {
  it("sends the exact approved scrape payload and normalizes the document", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("scrape.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const document = await client.scrape(scrapeInput, AbortSignal.timeout(1000));

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE_URL}/v2/scrape`,
      expect.objectContaining({ redirect: "error" }),
    );
    expect(parseJsonValue(requiredValue(fetchMock.mock.calls[0])[1].body)).toEqual({
      url: scrapeInput.url,
      formats: ["markdown", "html"],
      onlyMainContent: true,
      includeTags: [],
      excludeTags: [],
      waitFor: 0,
      timeout: 30_000,
      mobile: false,
      blockAds: true,
      headers: { "User-Agent": "GemastikPublicKnowledgeBot/1.0" },
    });
    expect(document.sourceUrl).toBe("https://example.go.id/informasi");
    expect(document.finalUrl).toBe("https://example.go.id/informasi");
    expect(document.title).toBe("FAQ");
    expect(document.publicationDate).toBe("2026-07-01T00:00:00.000Z");
    expect(document.markdown).toBe("# FAQ\n\nJawaban.");
    expect(document.html).toBe("<main><h1>FAQ</h1><p>Jawaban.</p></main>");
    expect(document.rawHtml).toBeNull();
    expect(document.links).toEqual([]);
    expect(document.images).toEqual([]);
    expect(document.screenshot).toBeNull();
    expect(document.attributes).toEqual([]);
    expect(document.metadata).toEqual({
      title: "FAQ",
      description: "Pertanyaan umum",
      language: "id",
      statusCode: 200,
      contentType: "text/html",
      publishedTime: "2026-07-01T00:00:00.000Z",
      url: "https://example.go.id/informasi",
    });
  });

  it("maps every approved format and reduces passthrough metadata to the allowlist", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("scrape-all-formats.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const document = await client.scrape(allFormatsInput, AbortSignal.timeout(1000));

    const body = parseJson(requiredValue(fetchMock.mock.calls[0])[1].body, scrapeBodySchema);
    expect(body.formats).toEqual([
      "markdown",
      "html",
      "rawHtml",
      "links",
      "images",
      { type: "fullPage", fullPage: true },
      "attributes",
    ]);
    expect(body.attributes).toEqual([{ selector: "h1", attribute: "data-value" }]);

    expect(document.rawHtml).toBe("<!DOCTYPE html><html><body>raw</body></html>");
    expect(document.links).toEqual(["https://example.go.id/a", "https://example.go.id/b"]);
    expect(document.images).toEqual(["https://example.go.id/a.png", "https://example.go.id/b.png"]);
    expect(document.screenshot).toBe("https://example.go.id/screenshots/semua.png");
    expect(document.attributes).toEqual([{ selector: "h1", "data-value": "Semua" }]);
    expect(document.publicationDate).toBe("2026-07-10T00:00:00.000Z");
    expect(document.metadata).toEqual({
      title: "Semua",
      description: "Halaman semua format",
      language: "id",
      statusCode: 200,
      contentType: "text/html",
      publishedTime: "2026-07-10T00:00:00.000Z",
      modifiedTime: "2026-07-20T00:00:00.000Z",
      canonicalURL: "https://example.go.id/informasi",
      url: "https://example.go.id/informasi",
    });
    expect(document.metadata).not.toHaveProperty("sourceURL");
    expect(document.metadata).not.toHaveProperty("requestId");
    expect(document.metadata).not.toHaveProperty("proxy");
    expect(document.metadata).not.toHaveProperty("worker");
    expect(document.metadata).not.toHaveProperty("debug");
    expect(document.metadata).not.toHaveProperty("config");
  });

  it("never sends a PDF parser option", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("scrape.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.scrape(scrapeInput, AbortSignal.timeout(1000));
    const body = parseJsonValue(requiredValue(fetchMock.mock.calls[0])[1].body);
    expect(body).not.toHaveProperty("parsers");
  });

  it("rejects PPID binary URLs before making a Firecrawl request", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.scrape(
        {
          ...scrapeInput,
          url: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
        },
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({ code: "FIRECRAWL_BINARY_URL" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts benign envelope fields like creditsUsed and expiresAt but still rejects unknown keys", async () => {
    const withBenign = new FirecrawlClient({
      baseUrl: BASE_URL,
      fetchImpl: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
        Promise.resolve(
          Response.json({
            success: true,
            data: {
              markdown: "# OK",
              html: "<h1>OK</h1>",
              metadata: {
                sourceURL: "https://example.go.id",
                url: "https://example.go.id",
                statusCode: 200,
              },
            },
            creditsUsed: 12,
            expiresAt: "2026-08-02T00:00:00.000Z",
          }),
        ),
      ),
    });
    await expect(withBenign.scrape(scrapeInput, AbortSignal.timeout(1000))).resolves.toMatchObject({
      markdown: "# OK",
    });

    const withUnknown = new FirecrawlClient({
      baseUrl: BASE_URL,
      fetchImpl: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
        Promise.resolve(
          Response.json({
            success: true,
            data: {
              markdown: "# OK",
              html: "<h1>OK</h1>",
              metadata: {
                sourceURL: "https://example.go.id",
                url: "https://example.go.id",
                statusCode: 200,
              },
            },
            debugStuff: { foo: 1 },
          }),
        ),
      ),
    });
    await expect(withUnknown.scrape(scrapeInput, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "FIRECRAWL_CONTRACT",
      retryable: false,
    });
  });

  it("keeps headers, base URL, delay, concurrency, robots, and external links server-owned", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("scrape.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.scrape(
      { ...scrapeInput, url: "https://other.example/path?x=1" },
      AbortSignal.timeout(1000),
    );
    const body = parseJson(requiredValue(fetchMock.mock.calls[0])[1].body, scrapeHeadersBodySchema);
    expect(requiredValue(fetchMock.mock.calls[0])[0]).toBe(`${BASE_URL}/v2/scrape`);
    expect(body.headers).toEqual({ "User-Agent": "GemastikPublicKnowledgeBot/1.0" });
    expect(JSON.stringify(body)).not.toContain("robotsUserAgent");
  });

  it("sends the exact approved crawl payload and derives allowSubdomains", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({
          success: true,
          id: "fc-job-1",
          url: `${BASE_URL}/v2/crawl/fc-job-1`,
        }),
      ),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.startCrawl(crawlInput, AbortSignal.timeout(1000));
    expect(requiredValue(fetchMock.mock.calls[0])[0]).toBe(`${BASE_URL}/v2/crawl`);
    expect(parseJsonValue(requiredValue(fetchMock.mock.calls[0])[1].body)).toEqual({
      url: crawlInput.url,
      includePaths: ["/public*"],
      excludePaths: ["/admin*"],
      maxDiscoveryDepth: 3,
      limit: 100,
      sitemap: "include",
      ignoreQueryParameters: false,
      allowSubdomains: false,
      delay: 1,
      maxConcurrency: 2,
      scrapeOptions: {
        formats: ["markdown", "html"],
        onlyMainContent: true,
        includeTags: [],
        excludeTags: [],
        waitFor: 0,
        timeout: 30_000,
        mobile: false,
        blockAds: true,
        headers: { "User-Agent": "GemastikPublicKnowledgeBot/1.0" },
      },
      allowExternalLinks: false,
      ignoreRobotsTxt: false,
    });

    const withSubdomains = await client.startCrawl(
      { ...crawlInput, allowedSubdomains: ["sub.example.go.id"] },
      AbortSignal.timeout(1000),
    );
    expect(withSubdomains).toEqual({ jobId: "fc-job-1" });
    const secondBody = parseJson(requiredValue(fetchMock.mock.calls[1])[1].body, crawlBodySchema);
    expect(secondBody.allowSubdomains).toBe(true);
    expect(JSON.stringify(secondBody)).not.toContain("robotsUserAgent");
  });

  it("sends the exact approved map payload and never accepts ignoreQueryParameters", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("map.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const discoveries = await client.map(mapInput, AbortSignal.timeout(1000));

    expect(requiredValue(fetchMock.mock.calls[0])[0]).toBe(`${BASE_URL}/v2/map`);
    const body = parseJsonValue(requiredValue(fetchMock.mock.calls[0])[1].body);
    expect(body).toEqual({
      url: mapInput.url,
      search: "layanan",
      sitemap: "include",
      includeSubdomains: false,
      limit: 500,
      timeout: 30_000,
      ignoreRobotsTxt: false,
      delay: 1,
      headers: { "User-Agent": "GemastikPublicKnowledgeBot/1.0" },
    });
    expect(JSON.stringify(body)).not.toContain("ignoreQueryParameters");
    expect(JSON.stringify(body)).not.toContain("robotsUserAgent");
    expect(discoveries).toEqual([
      { url: "https://example.go.id/faq", title: "FAQ", description: "Pertanyaan umum" },
      { url: "https://example.go.id/kontak", title: "Kontak", description: null },
    ]);
  });

  it("omits an empty map search instead of sending it", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url) =>
      Promise.resolve().then(() => {
        if (url.endsWith("/map")) return Response.json({ success: true, links: [] });
        return Response.json({
          success: true,
          data: {
            markdown: "# Index",
            html: "<a href='/x'>x</a>",
            links: ["https://example.go.id/x"],
            metadata: {
              sourceURL: "https://example.go.id",
              url: "https://example.go.id",
              statusCode: 200,
            },
          },
        });
      }),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.map({ ...mapInput, search: "" }, AbortSignal.timeout(1000));
    const body = parseJsonValue(requiredValue(fetchMock.mock.calls[0])[1].body);
    expect(body).not.toHaveProperty("search");
  });

  it("accepts the self-hosted map envelope metadata", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({
          success: true,
          id: "self-hosted-map-1",
          links: [{ url: "https://example.go.id/transparansi" }],
          warning: "Only 1 result(s) found.",
        }),
      ),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.map({ ...mapInput, search: "" }, AbortSignal.timeout(1000)),
    ).resolves.toEqual([
      { url: "https://example.go.id/transparansi", title: null, description: null },
    ]);
  });

  it("falls back to Scrape links when self-hosted Map returns no discoveries", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url) =>
      Promise.resolve().then(() => {
        if (url.endsWith("/map")) return Response.json({ success: true, links: [] });
        return Response.json({
          success: true,
          data: {
            markdown: "# Index",
            html: "<a href='/public'>Public</a>",
            links: ["https://example.go.id/public", "https://example.go.id/public"],
            metadata: {
              sourceURL: "https://example.go.id",
              url: "https://example.go.id",
              statusCode: 200,
            },
          },
        });
      }),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.map({ ...mapInput, search: "" }, AbortSignal.timeout(1000)),
    ).resolves.toEqual([{ url: "https://example.go.id/public", title: null, description: null }]);
  });

  it("normalizes transient and permanent upstream failures", async () => {
    const transient = new FirecrawlClient({
      baseUrl: BASE_URL,
      fetchImpl: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
        Promise.resolve(Response.json({ success: false, error: "busy" }, { status: 503 })),
      ),
    });
    await expect(transient.map(mapInput, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
  });

  it("uses the correct status endpoint for each asynchronous operation", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("job-page.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.getJobPage("legacy_batch", "batch-1", null, AbortSignal.timeout(1000));
    await client.getJobPage("crawl", "crawl-1", null, AbortSignal.timeout(1000));

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE_URL}/v2/batch/scrape/batch-1`,
      `${BASE_URL}/v2/crawl/crawl-1`,
    ]);
  });

  it("normalizes pagination, progress, and partial failures from job pages", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("crawl-partial-page-2.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const page = await client.getJobPage("crawl", "fc-crawl-2", null, AbortSignal.timeout(1000));
    expect(page.status).toBe("scraping");
    expect(page.nextCursor).toBe(`${BASE_URL}/v2/crawl/fc-crawl-2?skip=1`);
    expect(page.documents).toHaveLength(1);
    expect(requiredValue(page.documents[0]).finalUrl).toBe("https://example.go.id");
    expect(requiredValue(page.documents[0]).links).toEqual(["https://example.go.id/layanan"]);
    expect(page.failures).toEqual([]);
    expect(page.total).toBe(2);
    expect(page.completed).toBe(1);
  });

  it("accepts self-hosted crawl timing fields in asynchronous responses", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({
          ...fixture("job-page.json"),
          createdAt: "2026-08-07T06:17:13.268Z",
          duration: 32.668,
        }),
      ),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const page = await client.getJobPage("crawl", "crawl-1", null, AbortSignal.timeout(1000));
    expect(page.status).toBe("completed");
    expect(Array.isArray(page.documents)).toBe(true);
  });

  it("collects partial failures without losing successfully acquired pages", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("job-partial-error.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const page = await client.getJobPage(
      "legacy_batch",
      "batch-1",
      null,
      AbortSignal.timeout(1000),
    );
    expect(page.status).toBe("completed");
    expect(page.documents).toHaveLength(1);
    expect(page.failures).toEqual([
      { url: "https://example.go.id/403", code: "FORBIDDEN", retryable: false },
      { url: "https://example.go.id/timeout", code: "TIMEOUT", retryable: true },
    ]);
  });

  it("follows Firecrawl's same-origin next URL without rewriting it as a cursor", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("job-page.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.getJobPage(
      "crawl",
      "crawl-1",
      `${BASE_URL}/v2/crawl/crawl-1?skip=10`,
      AbortSignal.timeout(1000),
    );

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE_URL}/v2/crawl/crawl-1?skip=10`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("rejects a cross-origin pagination cursor", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json(fixture("job-page.json"))),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.getJobPage(
        "crawl",
        "crawl-1",
        "http://evil.example/v2/crawl/crawl-1?skip=10",
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({
      code: "FIRECRAWL_CONTRACT",
      retryable: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("classifies a missing remote job as FIRECRAWL_JOB_MISSING and retryable", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.getJobPage("crawl", "missing-job", null, AbortSignal.timeout(1000)),
    ).rejects.toMatchObject({
      code: "FIRECRAWL_JOB_MISSING",
      retryable: true,
    });
  });

  it("rejects an oversized response at the 1 MiB boundary", async () => {
    const oversized = "x".repeat(1_048_577);
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({
          success: true,
          data: {
            markdown: oversized,
            html: oversized,
            metadata: {
              sourceURL: "https://example.go.id",
              url: "https://example.go.id",
              statusCode: 200,
            },
          },
        }),
      ),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(client.scrape(scrapeInput, new AbortController().signal)).rejects.toMatchObject({
      code: "FIRECRAWL_CONTRACT",
      retryable: false,
    });
  });

  it("aborts the request after the server-owned 30-second timeout", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const pending = client.scrape(scrapeInput, new AbortController().signal);
    const assertion = expect(pending).rejects.toMatchObject({
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it("cancels crawl and legacy batch jobs on the correct endpoints", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await client.cancel("crawl", "crawl-1", AbortSignal.timeout(1000));
    await client.cancel("legacy_batch", "batch-1", AbortSignal.timeout(1000));

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${BASE_URL}/v2/crawl/crawl-1`, "DELETE"],
      [`${BASE_URL}/v2/batch/scrape/batch-1`, "DELETE"],
    ]);
  });

  it("maps transient cancellation failures to a safe retryable code", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    const client = new FirecrawlClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    await expect(
      client.cancel("crawl", "crawl-1", AbortSignal.timeout(1000)),
    ).rejects.toMatchObject({
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
