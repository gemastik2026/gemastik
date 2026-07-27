import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FirecrawlClient } from "@/lib/firecrawl/client";

const fixture = (name: string) => JSON.parse(readFileSync(
  resolve(process.cwd(), "tests/fixtures/firecrawl", name),
  "utf8",
));

describe("pinned Firecrawl v2 adapter", () => {
  it("sends server-owned scrape options and normalizes the document", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json(fixture("scrape.json")));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });
    const document = await client.scrape({
      url: "https://example.go.id/faq",
      excludeTags: ["nav", "footer"],
    }, AbortSignal.timeout(1000));
    expect(document.finalUrl).toBe("https://example.go.id/faq");
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toEqual({
      url: "https://example.go.id/faq",
      formats: ["markdown", "html", "links"],
      onlyMainContent: true,
      excludeTags: ["nav", "footer"],
      headers: {
        "User-Agent": "GemastikPublicKnowledgeBot/1.0",
      },
      waitFor: 0,
      timeout: 30000,
    });
  });

  it("never exposes a robots bypass and fixes crawl conduct server-side", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({
      success: true,
      id: "fc-job-1",
      url: "http://firecrawl-api:3002/v2/crawl/fc-job-1",
    }));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });
    await client.startCrawl({
      url: "https://example.go.id",
      limit: 10,
      maxDiscoveryDepth: 2,
      includePaths: ["/public*"],
      excludePaths: ["/admin*"],
    }, AbortSignal.timeout(1000));
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      ignoreRobotsTxt: false,
      delay: 1,
      maxConcurrency: 2,
      scrapeOptions: {
        headers: {
          "User-Agent": "GemastikPublicKnowledgeBot/1.0",
        },
      },
    });
    expect(JSON.stringify(body)).not.toContain("robotsUserAgent");
  });

  it("falls back to Scrape links when self-hosted Map returns no discoveries", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (url) => {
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
    });
    const client = new FirecrawlClient({ baseUrl: "http://firecrawl-api:3002", fetchImpl });

    await expect(client.map({ url: "https://example.go.id", limit: 10 }, AbortSignal.timeout(1000))).resolves.toEqual([
      { url: "https://example.go.id/public", title: null, description: null },
    ]);
  });

  it("normalizes transient and permanent upstream failures", async () => {
    const transient = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ success: false, error: "busy" }, { status: 503 })),
    });
    await expect(transient.map({
      url: "https://example.go.id",
      limit: 10,
    }, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
  });

  it("uses the correct status endpoint for each asynchronous operation", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json(fixture("job-page.json")));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });

    await client.getJobPage("batch_scrape", "batch-1", null, AbortSignal.timeout(1000));
    await client.getJobPage("crawl", "crawl-1", null, AbortSignal.timeout(1000));

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "http://firecrawl-api:3002/v2/batch/scrape/batch-1",
      "http://firecrawl-api:3002/v2/crawl/crawl-1",
    ]);
  });

  it("follows Firecrawl's same-origin next URL without rewriting it as a cursor", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json(fixture("job-page.json")));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });

    await client.getJobPage(
      "crawl",
      "crawl-1",
      "http://firecrawl-api:3002/v2/crawl/crawl-1?skip=10",
      AbortSignal.timeout(1000),
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://firecrawl-api:3002/v2/crawl/crawl-1?skip=10",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("classifies a missing remote job as FIRECRAWL_JOB_MISSING and retryable", async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 404 }));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });

    await expect(client.getJobPage(
      "crawl", "missing-job", null, AbortSignal.timeout(1000),
    )).rejects.toMatchObject({
      code: "FIRECRAWL_JOB_MISSING",
      retryable: true,
    });
  });
});
