import { describe, expect, it } from "vitest";
import { safeScrapeEvent } from "@/lib/web-scraping/telemetry";

describe("scraping telemetry", () => {
  it("allows counters and rejects content-bearing or secret fields", () => {
    expect(safeScrapeEvent({
      event: "web_scrape.run_completed",
      correlationId: "00000000-0000-4000-8000-000000000001",
      durationMs: 1200,
      discovered: 12,
      unchanged: 8,
      failed: 1,
    })).toEqual(expect.objectContaining({ discovered: 12, unchanged: 8 }));
    for (const forbidden of [
      { content: "page body" },
      { url: "https://example.go.id/secret" },
      { objectKey: "tenant/path" },
      { workspaceKey: "a".repeat(64) },
      { authorization: "Bearer secret" },
    ]) expect(() => safeScrapeEvent({
      event: "web_scrape.invalid",
      correlationId: "00000000-0000-4000-8000-000000000001",
      ...forbidden,
    })).toThrow("UNSAFE_TELEMETRY_FIELD");
  });
});
