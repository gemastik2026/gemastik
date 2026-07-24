import { describe, expect, it } from "vitest";
import { parseResultQuery } from "@/lib/web-scraping/queries";

describe("web scrape result query", () => {
  it("accepts approved filters and drops unknown values", () => {
    expect(parseResultQuery({
      state: "ready_for_review",
      change: "changed",
      media: "application/pdf",
      domain: "ppid.bojonegorokab.go.id",
    })).toMatchObject({
      state: "ready_for_review",
      change: "changed",
      mediaType: "application/pdf",
      domain: "ppid.bojonegorokab.go.id",
      limit: 25,
    });
    expect(parseResultQuery({ state: "processing_internal" }).state).toBeUndefined();
  });
});
