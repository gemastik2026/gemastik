import { describe, expect, it, vi } from "vitest";
import { createDirectDocumentAcquisitionPort } from "@/worker/scraping-worker";
import type { FirecrawlDocument } from "@/lib/firecrawl/contracts";
import type { ClaimedScrapeAttempt } from "@/lib/web-scraping/worker-types";

const document: FirecrawlDocument = {
  sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
  finalUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
  title: "SOP",
  publicationDate: null,
  markdown: "# SOP",
  html: null,
  rawHtml: null,
  links: [],
  images: [],
  screenshot: null,
  attributes: [],
  metadata: {},
};

function attemptFixture(): ClaimedScrapeAttempt {
  return {
    jobId: "job-1",
    attemptId: "attempt-1",
    attempt: 1,
    spaceId: "space-1",
    ownerScope: "institution",
    institutionId: "institution-1",
    ownerPrefix: "institution-1",
    operation: "crawl",
    sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik",
    requestOptions: {
      includePaths: [],
      excludePaths: [],
      maxPathDepth: 2,
      maxDiscoveryDepth: 2,
      limit: 100,
      sitemap: "include",
      ignoreQueryParameters: false,
      allowedSubdomains: ["files.ppid.bojonegorokab.go.id"],
      autoPublish: true,
      scrape: {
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
      },
    },
    firecrawlJobId: "fc-1",
    cancelRequestedAt: null,
    leaseOwner: "worker-1",
    maxAutomaticRetries: 2,
  };
}

describe("scraping worker direct document port", () => {
  it("passes the attempt host policy and parse workspace to the asset parser", async () => {
    const parser = vi.fn().mockResolvedValue(document);
    const parseClient = {} as never;
    const port = createDirectDocumentAcquisitionPort({
      attempt: attemptFixture(),
      workspaceKey: "a".repeat(64),
      parseClient,
      parseAssetDocument: parser,
    });
    const signal = new AbortController().signal;

    await port({
      attempt: attemptFixture(),
      url: document.sourceUrl,
      signal,
    });

    expect(parser).toHaveBeenCalledWith(
      {
        url: document.sourceUrl,
        allowedHosts: ["ppid.bojonegorokab.go.id", "files.ppid.bojonegorokab.go.id"],
        workspaceKey: "a".repeat(64),
        idempotencyScope: "attempt-1",
        signal,
      },
      { parseClient },
    );
  });
});
