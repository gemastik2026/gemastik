import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CRAWL_OPTIONS,
  DEFAULT_MAP_OPTIONS,
  DEFAULT_SCRAPE_OPTIONS,
  idempotencyKeySchema,
  mapSelectionSchema,
  parseScrapeJobRequest,
  reviewScrapeResultsSchema,
  scrapeAdditionalFormatSchema,
  scrapeJobCreateSchema,
  scrapeJobDetailQuerySchema,
  scrapeJobListQuerySchema,
} from "@/lib/web-scraping/job-schema";
import type { VerifiedActor } from "@/lib/auth/types";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";

const { apiServerRequest } = vi.hoisted(() => ({
  apiServerRequest:
    vi.fn<
      (
        path: string,
        init?: unknown,
      ) => Promise<{ ok: boolean; status: number; error: string | null; data: unknown }>
    >(),
}));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import { getScrapeJobCollection, parseScrapeJobCollectionQuery } from "@/lib/web-scraping/queries";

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

const validCrawlOptions = {
  includePaths: [],
  excludePaths: [],
  maxPathDepth: 2,
  maxDiscoveryDepth: 2,
  limit: 100,
  sitemap: "include",
  ignoreQueryParameters: false,
  allowedSubdomains: [],
  scrape: validScrapeOptions,
};

const validMapOptions = {
  search: "",
  sitemap: "include",
  includeSubdomains: false,
  limit: 5_000,
  timeoutMs: 30_000,
};

const uuid = "00000000-0000-4000-8000-000000000001";

const forbiddenKeys = [
  "apiKey",
  "baseUrl",
  "authorization",
  "headers",
  "actions",
  "skipTlsVerification",
  "proxy",
  "location",
  "allowExternalLinks",
  "webhook",
  "summary",
  "branding",
  "changeTracking",
  "cache",
  "pii",
  "lockdown",
  "zeroRetention",
  "extract",
  "searchEndpoint",
] as const;

describe("scrape job create schema", () => {
  it("accepts one valid request per operation", () => {
    expect(
      scrapeJobCreateSchema.parse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: validScrapeOptions,
      }),
    ).toMatchObject({ operation: "scrape", sourceUrl: "https://example.go.id/informasi" });
    expect(
      scrapeJobCreateSchema.parse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: validCrawlOptions,
      }),
    ).toMatchObject({ operation: "crawl" });
    expect(
      scrapeJobCreateSchema.parse({
        operation: "map",
        sourceUrl: "https://example.go.id/informasi",
        options: validMapOptions,
      }),
    ).toMatchObject({ operation: "map" });
  });

  it("keeps the exported defaults valid for their operation", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: DEFAULT_SCRAPE_OPTIONS,
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: DEFAULT_CRAWL_OPTIONS,
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "map",
        sourceUrl: "https://example.go.id/informasi",
        options: DEFAULT_MAP_OPTIONS,
      }).success,
    ).toBe(true);
    expect(DEFAULT_CRAWL_OPTIONS.scrape).toEqual(DEFAULT_SCRAPE_OPTIONS);
    expect(DEFAULT_CRAWL_OPTIONS.autoPublish).toBe(true);
  });

  it("defaults Crawl auto-publish on when the option is omitted", () => {
    const parsed = scrapeJobCreateSchema.parse({
      operation: "crawl",
      sourceUrl: "https://example.go.id/informasi",
      options: validCrawlOptions,
    });
    expect(parsed.operation).toBe("crawl");
    if (parsed.operation !== "crawl") throw new Error("expected Crawl request");
    expect(parsed.options.autoPublish).toBe(true);
  });

  it("rejects unsupported request options (forbidden-key matrix)", () => {
    for (const key of forbiddenKeys) {
      const parsed = scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, [key]: true },
      });
      expect(parsed.success).toBe(false);
    }
  });

  it("rejects unknown top-level and nested option keys", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: validScrapeOptions,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, unexpected: true },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "map",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validMapOptions, webhook: {} },
      }).success,
    ).toBe(false);
  });

  it("keeps Markdown out of additionalFormats because it is always internal", () => {
    expect(scrapeAdditionalFormatSchema.safeParse("markdown").success).toBe(false);
    expect(scrapeAdditionalFormatSchema.options).not.toContain("markdown");
    for (const format of [
      "html",
      "rawHtml",
      "links",
      "images",
      "screenshot",
      "fullPageScreenshot",
      "attributes",
      "metadata",
    ]) {
      expect(scrapeAdditionalFormatSchema.safeParse(format).success).toBe(true);
    }
  });

  it("requires the attributes format whenever attributes are selected", () => {
    const withAttributes = {
      ...validScrapeOptions,
      attributes: [{ selector: "h1", attribute: "text" }],
    };
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: withAttributes,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...withAttributes, additionalFormats: ["attributes"] },
      }).success,
    ).toBe(true);
  });

  it("rejects selecting both screenshot modes", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, additionalFormats: ["screenshot", "fullPageScreenshot"] },
      }).success,
    ).toBe(false);
  });

  it("enforces wait and timeout boundaries", () => {
    for (const waitMs of [0, 10_000]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "scrape",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validScrapeOptions, waitMs },
        }).success,
      ).toBe(true);
    }
    for (const waitMs of [-1, 10_001, 1.5]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "scrape",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validScrapeOptions, waitMs },
        }).success,
      ).toBe(false);
    }
    for (const timeoutMs of [1_000, 30_000]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "scrape",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validScrapeOptions, timeoutMs },
        }).success,
      ).toBe(true);
    }
    for (const timeoutMs of [999, 30_001, 1.5]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "scrape",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validScrapeOptions, timeoutMs },
        }).success,
      ).toBe(false);
    }
    for (const timeoutMs of [1_000, 30_000]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "map",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validMapOptions, timeoutMs },
        }).success,
      ).toBe(true);
    }
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "map",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validMapOptions, timeoutMs: 30_001 },
      }).success,
    ).toBe(false);
  });

  it("enforces crawl depth and limit boundaries", () => {
    for (const maxPathDepth of [0, 10]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "crawl",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validCrawlOptions, maxPathDepth },
        }).success,
      ).toBe(true);
    }
    for (const maxPathDepth of [-1, 11]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "crawl",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validCrawlOptions, maxPathDepth },
        }).success,
      ).toBe(false);
    }
    for (const maxDiscoveryDepth of [0, 10]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "crawl",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validCrawlOptions, maxDiscoveryDepth },
        }).success,
      ).toBe(true);
    }
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, maxDiscoveryDepth: 11 },
      }).success,
    ).toBe(false);
    for (const limit of [1, 1_000]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "crawl",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validCrawlOptions, limit },
        }).success,
      ).toBe(true);
    }
    for (const limit of [0, 1_001]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "crawl",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validCrawlOptions, limit },
        }).success,
      ).toBe(false);
    }
  });

  it("enforces map limit boundaries", () => {
    for (const limit of [1, 5_000]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "map",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validMapOptions, limit },
        }).success,
      ).toBe(true);
    }
    for (const limit of [0, 5_001]) {
      expect(
        scrapeJobCreateSchema.safeParse({
          operation: "map",
          sourceUrl: "https://example.go.id/informasi",
          options: { ...validMapOptions, limit },
        }).success,
      ).toBe(false);
    }
  });

  it("enforces collection-size boundaries", () => {
    const formats = (count: number) =>
      ["html", "rawHtml", "links", "images", "screenshot", "attributes", "metadata"].slice(
        0,
        count,
      );
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, additionalFormats: formats(7) },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: {
          ...validScrapeOptions,
          additionalFormats: Array.from({ length: 9 }, () => "html"),
        },
      }).success,
    ).toBe(false);

    const selectors = (count: number) =>
      Array.from({ length: count }, (_, i) => `.sel-${String(i)}`);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, includeSelectors: selectors(50) },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, includeSelectors: selectors(51) },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, excludeSelectors: selectors(51) },
      }).success,
    ).toBe(false);

    const attributes = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ selector: `.a-${String(i)}`, attribute: "text" }));
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: {
          ...validScrapeOptions,
          additionalFormats: ["attributes"],
          attributes: attributes(20),
        },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: {
          ...validScrapeOptions,
          additionalFormats: ["attributes"],
          attributes: attributes(21),
        },
      }).success,
    ).toBe(false);

    const paths = (count: number) => Array.from({ length: count }, (_, i) => `/path-${String(i)}`);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, includePaths: paths(100) },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, includePaths: paths(101) },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, excludePaths: paths(101) },
      }).success,
    ).toBe(false);

    const subdomains = (count: number) =>
      Array.from({ length: count }, (_, i) => `sub-${String(i)}.example.go.id`);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, allowedSubdomains: subdomains(20) },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, allowedSubdomains: subdomains(21) },
      }).success,
    ).toBe(false);
  });

  it("validates selectors, paths, and hostnames", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, includeSelectors: [""] },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, includeSelectors: ["a".repeat(121)] },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, includePaths: ["berita"] },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, includePaths: ["/berita"] },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, includePaths: [`/${"a".repeat(500)}`] },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, allowedSubdomains: ["bad_host.example.go.id"] },
      }).success,
    ).toBe(false);
    const parsed = scrapeJobCreateSchema.safeParse({
      operation: "crawl",
      sourceUrl: "https://example.go.id/informasi",
      options: { ...validCrawlOptions, allowedSubdomains: ["News.EXAMPLE.GO.ID"] },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.operation === "crawl") {
      expect(parsed.data.options.allowedSubdomains).toEqual(["news.example.go.id"]);
    }
  });

  it("validates the nested Crawl scrape controls", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: {
          ...validCrawlOptions,
          scrape: { ...validScrapeOptions, waitMs: 5_000, timeoutMs: 15_000 },
        },
      }).success,
    ).toBe(true);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validCrawlOptions, scrape: { ...validScrapeOptions, waitMs: 99_999 } },
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "crawl",
        sourceUrl: "https://example.go.id/informasi",
        options: {
          ...validCrawlOptions,
          scrape: {
            ...validScrapeOptions,
            additionalFormats: ["screenshot", "fullPageScreenshot"],
          },
        },
      }).success,
    ).toBe(false);
  });

  it("enforces the source URL shape", () => {
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "ftp://example.go.id/informasi",
        options: validScrapeOptions,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://user:pass@example.go.id/informasi",
        options: validScrapeOptions,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: "https://example.go.id:8443/informasi",
        options: validScrapeOptions,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobCreateSchema.safeParse({
        operation: "scrape",
        sourceUrl: `https://example.go.id/${"a".repeat(4_100)}`,
        options: validScrapeOptions,
      }).success,
    ).toBe(false);
  });

  it("parses through parseScrapeJobRequest and rejects unknown values", () => {
    expect(
      parseScrapeJobRequest({
        operation: "map",
        sourceUrl: "https://example.go.id/informasi",
        options: validMapOptions,
      }).operation,
    ).toBe("map");
    expect(() =>
      parseScrapeJobRequest({
        operation: "scrape",
        sourceUrl: "https://example.go.id/informasi",
        options: { ...validScrapeOptions, apiKey: "secret" },
      }),
    ).toThrow();
  });
});

describe("scrape job query schemas", () => {
  it("defaults the list query and coerces limit", () => {
    expect(scrapeJobListQuerySchema.parse({})).toEqual({
      operation: null,
      state: null,
      search: null,
      cursor: null,
      limit: 25,
    });
    expect(scrapeJobListQuerySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(
      scrapeJobListQuerySchema.parse({ operation: "crawl", state: "needs_review" }),
    ).toMatchObject({ operation: "crawl", state: "needs_review" });
    expect(scrapeJobListQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(scrapeJobListQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(scrapeJobListQuerySchema.safeParse({ unknown: true }).success).toBe(false);
  });

  it("requires resultId and artifact together on the detail query", () => {
    expect(scrapeJobDetailQuerySchema.parse({}).download).toBe(false);
    expect(scrapeJobDetailQuerySchema.parse({ download: "true" }).download).toBe(true);
    expect(
      scrapeJobDetailQuerySchema.safeParse({
        resultId: uuid,
        artifact: "markdown",
      }).success,
    ).toBe(true);
    expect(
      scrapeJobDetailQuerySchema.safeParse({
        resultId: uuid,
      }).success,
    ).toBe(false);
    expect(
      scrapeJobDetailQuerySchema.safeParse({
        artifact: "markdown",
      }).success,
    ).toBe(false);
    expect(
      scrapeJobDetailQuerySchema.safeParse({
        resultId: "not-a-uuid",
        artifact: "markdown",
      }).success,
    ).toBe(false);
  });

  it("bounds review decisions to unique entries", () => {
    expect(
      reviewScrapeResultsSchema.safeParse({
        decisions: [{ resultId: uuid, decision: "approve" }],
      }).success,
    ).toBe(true);
    const decisions = Array.from({ length: 100 }, (_, i) => ({
      resultId: `00000000-0000-4000-8000-${(i + 1).toString(16).padStart(12, "0")}`,
      decision: i % 2 ? ("reject" as const) : ("approve" as const),
    }));
    expect(reviewScrapeResultsSchema.safeParse({ decisions }).success).toBe(true);
    expect(reviewScrapeResultsSchema.safeParse({ decisions: [] }).success).toBe(false);
    expect(
      reviewScrapeResultsSchema.safeParse({
        decisions: [
          { resultId: uuid, decision: "approve" },
          { resultId: uuid, decision: "reject" },
        ],
      }).success,
    ).toBe(false);
    expect(
      reviewScrapeResultsSchema.safeParse({
        decisions: [{ resultId: uuid, decision: "skip" }],
      }).success,
    ).toBe(false);
  });

  it("bounds map selection to unique discovery IDs", () => {
    expect(mapSelectionSchema.safeParse({ resultIds: [uuid] }).success).toBe(true);
    const ids = Array.from(
      { length: 100 },
      (_, i) => `00000000-0000-4000-8000-${(i + 1).toString(16).padStart(12, "0")}`,
    );
    expect(mapSelectionSchema.safeParse({ resultIds: ids }).success).toBe(true);
    expect(mapSelectionSchema.safeParse({ resultIds: [] }).success).toBe(false);
    expect(mapSelectionSchema.safeParse({ resultIds: [uuid, uuid] }).success).toBe(false);
  });

  it("accepts only a UUID idempotency key", () => {
    expect(idempotencyKeySchema.safeParse(uuid).success).toBe(true);
    expect(idempotencyKeySchema.safeParse("not-a-uuid").success).toBe(false);
  });
});

const platformActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};
const platformContext = createPlatformKnowledgeContext(platformActor);

function apiJobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid,
    knowledge_space_id: "00000000-0000-4000-8000-000000000010",
    operation: "scrape",
    source_url: "https://example.go.id/informasi",
    state: "queued",
    attempt_count: 0,
    counts: {},
    last_error_code: null,
    last_error_summary: null,
    options_purged_at: null,
    created_at: "2026-12-10T01:00:00.123Z",
    updated_at: "2026-12-10T01:00:00.123Z",
    owner_scope: "platform",
    institution_id: null,
    institution_slug: null,
    institution_name: null,
    institution_status: null,
    ...overrides,
  };
}

function apiOk(data: unknown) {
  return { ok: true, status: 200, error: null, data };
}

describe("scrape job collection cursor contract", () => {
  beforeEach(() => {
    apiServerRequest.mockReset();
  });

  it("uses API nextCursor directly and sends it on the next page request", async () => {
    const firstRow = apiJobRow();
    const secondRow = apiJobRow({ id: "00000000-0000-4000-8000-000000000002" });
    const apiStartCursor = Buffer.from(`2026-12-10T01:00:00.123600Z\x00${firstRow.id}`).toString(
      "base64url",
    );
    const apiNextCursor = Buffer.from(`2026-12-10T01:00:00.123900Z\x00${firstRow.id}`).toString(
      "base64url",
    );
    apiServerRequest
      .mockResolvedValueOnce(apiOk({ items: [firstRow], nextCursor: apiNextCursor }))
      .mockResolvedValueOnce(apiOk({ items: [secondRow], nextCursor: null }));

    const firstQuery = parseScrapeJobCollectionQuery({
      cursor: apiStartCursor,
      page: "2",
    });
    expect(firstQuery.cursor).toBe(apiStartCursor);
    expect(firstQuery.page).toBeUndefined();

    const first = await getScrapeJobCollection({ context: platformContext, query: firstQuery });

    expect(first.items.map((item) => item.id)).toEqual([firstRow.id]);
    expect(first.nextCursor).toBe(apiNextCursor);
    expect(first.nextCursor).not.toBe(
      Buffer.from(`2026-12-10T01:00:00.123Z\x00${firstRow.id}`).toString("base64url"),
    );
    const firstPath = apiServerRequest.mock.calls[0]?.[0];
    if (typeof firstPath !== "string") throw new Error("Expected request path");
    const firstUrl = new URL(firstPath, "http://localhost");
    expect(firstUrl.searchParams.get("mode")).toBeNull();
    expect(firstUrl.searchParams.get("page")).toBeNull();
    expect(firstUrl.searchParams.get("cursor")).toBe(apiStartCursor);
    expect(firstUrl.searchParams.get("limit")).toBe("25");

    const secondQuery = parseScrapeJobCollectionQuery({ cursor: apiNextCursor });
    expect(secondQuery.page).toBeUndefined();
    const second = await getScrapeJobCollection({ context: platformContext, query: secondQuery });

    expect(second.items.map((item) => item.id)).toEqual([secondRow.id]);
    expect(second.nextCursor).toBeNull();
    const secondPath = apiServerRequest.mock.calls[1]?.[0];
    if (typeof secondPath !== "string") throw new Error("Expected request path");
    const secondUrl = new URL(secondPath, "http://localhost");
    expect(secondUrl.searchParams.get("mode")).toBeNull();
    expect(secondUrl.searchParams.get("page")).toBeNull();
    expect(secondUrl.searchParams.get("cursor")).toBe(apiNextCursor);
  });

  it("requires nextCursor on cursor collection API responses", async () => {
    const cursor = Buffer.from(`2026-12-10T01:00:00.123900Z\x00${uuid}`).toString("base64url");
    apiServerRequest.mockResolvedValueOnce(apiOk({ items: [apiJobRow()] }));

    await expect(
      getScrapeJobCollection({
        context: platformContext,
        query: parseScrapeJobCollectionQuery({ cursor }),
      }),
    ).rejects.toThrow();
  });

  it("keeps numbered collection behavior by default", async () => {
    const row = apiJobRow();
    apiServerRequest.mockResolvedValueOnce(
      apiOk({ items: [row], page: 1, pageSize: 25, totalItems: 1, totalPages: 1 }),
    );

    const query = parseScrapeJobCollectionQuery({});
    expect(query.cursor).toBeNull();
    expect(query.page).toBe(1);
    const result = await getScrapeJobCollection({ context: platformContext, query });

    expect(result.items.map((item) => item.id)).toEqual([row.id]);
    expect(result.nextCursor).toBeNull();
    const path = apiServerRequest.mock.calls[0]?.[0];
    if (typeof path !== "string") throw new Error("Expected request path");
    const url = new URL(path, "http://localhost");
    expect(url.searchParams.get("mode")).toBe("numbered");
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("cursor")).toBeNull();
  });
});
