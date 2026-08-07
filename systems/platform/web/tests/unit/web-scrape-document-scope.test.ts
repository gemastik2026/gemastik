import { describe, expect, it } from "vitest";
import {
  isCrawlCandidateInScope,
  isPpidDocumentDownloadUrl,
} from "@/lib/web-scraping/document-scope";

describe("PPID Crawl document scope", () => {
  it("accepts same-host PPID download paths from the listing page", () => {
    expect(isPpidDocumentDownloadUrl(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "https://ppid.bojonegorokab.go.id/dokumen/masterplan/download?page=1",
    )).toBe(true);
  });

  it("accepts pagination on the listing path at zero child depth", () => {
    expect(isCrawlCandidateInScope(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "https://ppid.bojonegorokab.go.id/dokumen-publik?page=2",
      0,
    )).toBe(true);
  });

  it("rejects external, lookalike, and non-download paths", () => {
    expect(isPpidDocumentDownloadUrl(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "https://evil.example/dokumen/masterplan/download",
    )).toBe(false);
    expect(isPpidDocumentDownloadUrl(
      "https://ppid.bojonegorokab.id/dokumen-publik",
      "https://ppid.bojonegorokab.id/dokumen-publik/download",
    )).toBe(false);
    expect(isCrawlCandidateInScope(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "https://ppid.bojonegorokab.go.id/dokumen/masterplan/view",
      10,
    )).toBe(false);
  });

  it("returns false for malformed candidates", () => {
    expect(isPpidDocumentDownloadUrl(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "not a url",
    )).toBe(false);
    expect(isCrawlCandidateInScope(
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
      "not a url",
      2,
    )).toBe(false);
  });
});
