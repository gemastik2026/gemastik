import { describe, expect, it } from "vitest";
import {
  isCrawlCandidateInScope,
  isPpidDocumentDownloadUrl,
  isPpidDocumentListingSourceUrl,
  isPpidDipSetiapSaatSourceUrl,
  ppidDocumentExcludePaths,
  isPpidRegulasiDownloadUrl,
} from "@/lib/web-scraping/document-scope";

describe("PPID Crawl document scope", () => {
  it("accepts same-host PPID download paths from the listing page", () => {
    expect(
      isPpidDocumentDownloadUrl(
        "https://ppid.bojonegorokab.go.id/dokumen-publik",
        "https://ppid.bojonegorokab.go.id/dokumen/masterplan/download?page=1",
      ),
    ).toBe(true);
  });

  it("returns server-owned exclusions so Firecrawl cannot fetch PPID documents", () => {
    expect(
      ppidDocumentExcludePaths("https://ppid.bojonegorokab.go.id/dokumen-publik?page=2"),
    ).toEqual(["/dokumen/*"]);
    expect(ppidDocumentExcludePaths("https://ppid.bojonegorokab.go.id/regulasi")).toEqual([
      "/regulasi/*",
    ]);
    expect(ppidDocumentExcludePaths("https://example.go.id/dokumen-publik")).toEqual([]);
  });

  it("recognizes PPID document listing sources that should use bounded link discovery", () => {
    expect(
      isPpidDocumentListingSourceUrl("https://ppid.bojonegorokab.go.id/dokumen-publik?page=2"),
    ).toBe(true);
    expect(isPpidDocumentListingSourceUrl("https://ppid.bojonegorokab.go.id/regulasi")).toBe(true);
    expect(isPpidDocumentListingSourceUrl("https://ppid.bojonegorokab.go.id/berita")).toBe(false);
    expect(isPpidDocumentListingSourceUrl("https://other.example/regulasi")).toBe(false);
  });

  it("accepts same-host PPID regulation download paths from the listing page", () => {
    expect(
      isPpidRegulasiDownloadUrl(
        "https://ppid.bojonegorokab.go.id/regulasi",
        "https://ppid.bojonegorokab.go.id/regulasi/20/download",
      ),
    ).toBe(true);
    expect(
      isCrawlCandidateInScope(
        "https://ppid.bojonegorokab.go.id/regulasi",
        "https://ppid.bojonegorokab.go.id/regulasi/20/download",
        0,
      ),
    ).toBe(true);
  });

  it("recognizes the PPID DIP setiap-saat source page", () => {
    expect(isPpidDipSetiapSaatSourceUrl("https://ppid.bojonegorokab.go.id/dip/setiap-saat")).toBe(
      true,
    );
    expect(isPpidDipSetiapSaatSourceUrl("https://ppid.bojonegorokab.go.id/dip/setiap-saat/")).toBe(
      true,
    );
    expect(isPpidDipSetiapSaatSourceUrl("https://ppid.bojonegorokab.go.id/dip/berkala")).toBe(
      false,
    );
    expect(isPpidDipSetiapSaatSourceUrl("https://other.example/dip/setiap-saat")).toBe(false);
  });

  it("rejects regulation download exceptions for other hosts and protocols", () => {
    expect(
      isPpidRegulasiDownloadUrl(
        "https://other.example/regulasi",
        "https://other.example/regulasi/20/download",
      ),
    ).toBe(false);
    expect(
      isCrawlCandidateInScope(
        "https://other.example/regulasi",
        "https://other.example/regulasi/20/download",
        0,
      ),
    ).toBe(false);
    expect(
      isPpidRegulasiDownloadUrl(
        "http://ppid.bojonegorokab.go.id/regulasi",
        "http://ppid.bojonegorokab.go.id/regulasi/20/download",
      ),
    ).toBe(false);
  });

  it("accepts pagination on the listing path at zero child depth", () => {
    expect(
      isCrawlCandidateInScope(
        "https://ppid.bojonegorokab.go.id/dokumen-publik",
        "https://ppid.bojonegorokab.go.id/dokumen-publik?page=2",
        0,
      ),
    ).toBe(true);
  });

  it("rejects external, lookalike, and non-download paths", () => {
    expect(
      isPpidDocumentDownloadUrl(
        "https://ppid.bojonegorokab.go.id/dokumen-publik",
        "https://evil.example/dokumen/masterplan/download",
      ),
    ).toBe(false);
    expect(
      isPpidDocumentDownloadUrl(
        "https://ppid.bojonegorokab.id/dokumen-publik",
        "https://ppid.bojonegorokab.id/dokumen-publik/download",
      ),
    ).toBe(false);
    expect(
      isCrawlCandidateInScope(
        "https://ppid.bojonegorokab.go.id/dokumen-publik",
        "https://ppid.bojonegorokab.go.id/dokumen/masterplan/view",
        10,
      ),
    ).toBe(false);
  });

  it("returns false for malformed candidates", () => {
    expect(
      isPpidDocumentDownloadUrl("https://ppid.bojonegorokab.go.id/dokumen-publik", "not a url"),
    ).toBe(false);
    expect(
      isCrawlCandidateInScope("https://ppid.bojonegorokab.go.id/dokumen-publik", "not a url", 2),
    ).toBe(false);
  });
});
