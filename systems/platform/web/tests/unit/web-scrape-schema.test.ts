import { describe, expect, it } from "vitest";
import {
  bulkActionSchema,
  scrapeConfigCreateSchema,
  scrapeConfigInputSchema,
  scrapeOperationSchema,
} from "@/lib/web-scraping/schema";

const bounded = {
  name: "Berita PPID",
  operation: "crawl",
  seedUrls: ["https://ppid.bojonegorokab.go.id/berita"],
  allowedDomains: ["ppid.bojonegorokab.go.id"],
  includePaths: ["/berita"],
  excludePaths: ["/admin"],
  maxPages: 50,
  maxDepth: 2,
  maxItems: null,
  maxDocumentBytes: 20_971_520,
  oldestContentDate: null,
  assetTypes: ["pdf", "png", "jpeg", "webp", "docx", "xlsx", "pptx"],
  noiseSelectors: ["nav", "footer", ".updated-at"],
  scheduleCron: null,
  timezone: "Asia/Jakarta",
  authenticationMode: "public",
};

describe("web scrape schemas", () => {
  it("uses the four approved operations and actions", () => {
    expect(["scrape", "batch_scrape", "map", "crawl"].map((v) => scrapeOperationSchema.parse(v)))
      .toHaveLength(4);
    expect(["keep", "discard", "reprocess", "retry"].map((v) => bulkActionSchema.parse(v)))
      .toHaveLength(4);
  });

  it("requires an explicit collection bound and public authentication", () => {
    expect(scrapeConfigInputSchema.parse(bounded).maxPages).toBe(50);
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      maxPages: null,
      maxDepth: null,
      maxItems: null,
      oldestContentDate: null,
    })).toThrow(/bound/i);
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      authenticationMode: "basic",
    })).toThrow();
  });

  it("keeps the browser input target-free and requires a target after enrichment", () => {
    expect(scrapeConfigInputSchema.parse(bounded)).not.toHaveProperty("targetAgentId");
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      targetAgentId: "00000000-0000-4000-8000-000000000001",
    })).toThrow();
    expect(scrapeConfigCreateSchema.parse({
      ...bounded,
      targetAgentId: "00000000-0000-4000-8000-000000000001",
    }).targetAgentId).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("rejects raw Firecrawl options and unsafe selector syntax", () => {
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      firecrawlOptions: { headers: { Authorization: "secret" } },
    })).toThrow();
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      noiseSelectors: ["script:has(input[name=password])"],
    })).toThrow();
  });
});
