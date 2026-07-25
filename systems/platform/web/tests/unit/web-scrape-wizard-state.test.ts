import { describe, expect, it } from "vitest";
import {
  createDefaultScrapeConfig,
  normalizeScrapeOperation,
  validateScrapeWizardStep,
} from "@/lib/web-scraping/wizard";

describe("web scrape wizard state", () => {
  it("starts public-only without any browser target", () => {
    const input = createDefaultScrapeConfig();
    expect(input).toMatchObject({
      operation: "scrape",
      authenticationMode: "public",
      candidateRetentionDays: 30,
      timezone: "Asia/Jakarta",
    });
    expect(input).not.toHaveProperty("targetAgentId");
  });

  it("drops extra URLs and crawl-only scheduling when changing operation", () => {
    const crawl = {
      ...createDefaultScrapeConfig(),
      operation: "crawl" as const,
      seedUrls: ["https://one.example.go.id", "https://two.example.go.id"],
      scheduleCron: "0 8 * * *",
    };
    expect(normalizeScrapeOperation(crawl, "scrape")).toMatchObject({
      operation: "scrape",
      seedUrls: ["https://one.example.go.id"],
      scheduleCron: null,
    });
  });

  it("defers collection-bound errors until Limits but keeps URL errors in Basic", () => {
    const map = {
      ...createDefaultScrapeConfig(),
      name: "Map PPID",
      operation: "map" as const,
      seedUrls: ["bad-url"],
      allowedDomains: ["ppid.example.go.id"],
    };
    expect(validateScrapeWizardStep(map, 0)).toHaveProperty("seedUrls");

    map.seedUrls = ["https://ppid.example.go.id"];
    expect(validateScrapeWizardStep(map, 0)).not.toHaveProperty("maxPages");
    expect(validateScrapeWizardStep(map, 2)).toHaveProperty("maxPages");
  });
});
