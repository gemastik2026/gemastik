import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { FirecrawlDocument, FirecrawlJobPage } from "@/lib/firecrawl/contracts";
import { acquireAssetDocument } from "@/lib/web-scraping/asset-document";
import type { AcquiredAsset, FetchAssetInput } from "@/lib/web-scraping/assets";
import { processClaimedAttempt } from "@/lib/web-scraping/pipeline";
import type { ClaimedScrapeAttempt, ScrapeAcquisitionPorts } from "@/lib/web-scraping/worker-types";

const SOURCE_URL = "https://ppid.bojonegorokab.go.id/dokumen-publik";
const WORKSPACE_KEY = "a".repeat(64);
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const;

function checksum(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function asset(url: string, mediaType: AcquiredAsset["mediaType"], body: string | Uint8Array): AcquiredAsset {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return {
    kind: "asset",
    sourceUrl: url,
    finalUrl: url,
    publicationDate: null,
    mediaType,
    bytes,
    rawChecksum: checksum(bytes),
  };
}

function listing(url: string, links: string[]): FirecrawlDocument {
  return {
    sourceUrl: url,
    finalUrl: url,
    title: "Daftar Dokumen Publik",
    publicationDate: null,
    markdown: "# Daftar Dokumen Publik",
    html: "<html><body><h1>Daftar Dokumen Publik</h1></body></html>",
    rawHtml: null,
    links,
    images: [],
    screenshot: null,
    attributes: [],
    metadata: { url },
  };
}

function attemptFixture(): ClaimedScrapeAttempt {
  return {
    jobId: "job-ppid",
    attemptId: "attempt-ppid",
    attempt: 1,
    spaceId: "global",
    ownerScope: "institution",
    institutionId: "institution-ppid",
    ownerPrefix: "institution-ppid",
    operation: "crawl",
    sourceUrl: SOURCE_URL,
    requestOptions: {
      includePaths: [],
      excludePaths: [],
      maxPathDepth: 2,
      maxDiscoveryDepth: 2,
      limit: 100,
      sitemap: "include",
      ignoreQueryParameters: false,
      allowedSubdomains: [],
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
    firecrawlJobId: null,
    cancelRequestedAt: null,
    leaseOwner: "worker-ppid",
    maxAutomaticRetries: 0,
  };
}

function fakeParseClient() {
  const jobs = new Map<string, { inputChecksum: string; markdown: Uint8Array; failed: boolean }>();
  return {
    createParseJob: vi.fn(async (
      _workspaceKey: string,
      metadata: { parseJobKey: string; inputChecksum: string; filename: string },
    ) => {
      const failed = metadata.filename.includes("failed");
      const markdown = new TextEncoder().encode(`# Parsed ${metadata.filename}`);
      jobs.set(metadata.parseJobKey, { inputChecksum: metadata.inputChecksum, markdown, failed });
      return {
        apiVersion: "1" as const,
        parseJobKey: metadata.parseJobKey,
        status: failed ? "failed" as const : "completed" as const,
        replayed: false,
        failure: failed ? { code: "UNSAFE_OFFICE_DOCUMENT" as const, retryable: false } : null,
      };
    }),
    getParseJob: vi.fn(),
    getParseManifest: vi.fn(async (_workspaceKey: string, parseJobKey: string) => {
      const job = jobs.get(parseJobKey);
      if (!job) throw new Error("parse job missing");
      return {
        apiVersion: "1" as const,
        parseJobKey,
        parserVersion: "mineru-fixture",
        pipelineVersion: "b".repeat(64),
        inputChecksum: job.inputChecksum,
        markdownChecksum: checksum(job.markdown),
        canonicalMediaType: "text/markdown" as const,
        sectionCount: 1,
        statistics: {
          textLength: job.markdown.byteLength,
          headingCount: 1,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown" as const, derivative: null },
        warnings: [],
        expiresAt: "2026-08-08T00:00:00+00:00",
      };
    }),
    downloadParseArtifact: vi.fn(async (_workspaceKey: string, parseJobKey: string) => {
      const job = jobs.get(parseJobKey);
      if (!job) throw new Error("parse job missing");
      return job.markdown;
    }),
    deleteParseJob: vi.fn().mockResolvedValue({}),
  };
}

describe("PPID Crawl multi-format fixture", () => {
  it("crawls all listing pages, parses approved formats, and isolates failures", async () => {
    const pdfUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/policy/download`;
    const docxUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/sop/download`;
    const markdownUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/readme/download`;
    const htmlUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/notice/download`;
    const legacyUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/legacy/download`;
    const failedUrl = `${SOURCE_URL.replace("dokumen-publik", "dokumen")}/failed/download`;
    const pdf = asset(pdfUrl, "application/pdf", "%PDF-1.7\n%%EOF");
    const docx = asset(docxUrl, DOCX_MIME, new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    const markdown = asset(markdownUrl, "text/markdown", "# Markdown PPID");
    const html = asset(htmlUrl, "text/html", "<html><body><h1>HTML PPID</h1></body></html>");
    const failed = asset(failedUrl, DOCX_MIME, new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
    const assets = new Map<string, AcquiredAsset>([
      [pdfUrl, pdf], [docxUrl, docx], [markdownUrl, markdown], [htmlUrl, html], [failedUrl, failed],
    ]);
    const parseClient = fakeParseClient();
    const fetchAsset = vi.fn(async (input: FetchAssetInput) => {
      if (input.url === legacyUrl) {
        throw Object.assign(new Error("Tipe asset application/msword tidak diizinkan"), {
          code: "ASSET_TYPE_DISABLED",
          retryable: false,
        });
      }
      const value = assets.get(input.url);
      if (!value) throw new Error(`fixture asset missing: ${input.url}`);
      return value;
    });
    const acquireDocument = ({ url, signal }: { attempt: ClaimedScrapeAttempt; url: string; signal: AbortSignal }) =>
      acquireAssetDocument({
        url,
        allowedHosts: ["ppid.bojonegorokab.go.id"],
        workspaceKey: WORKSPACE_KEY,
        signal,
      }, { fetchAsset, parseClient, wait: vi.fn().mockResolvedValue(undefined) });
    const pages: FirecrawlJobPage[] = [
      {
        status: "scraping",
        documents: [listing(SOURCE_URL, [pdfUrl, docxUrl, legacyUrl])],
        failures: [],
        nextCursor: "page-2",
      },
      {
        status: "scraping",
        documents: [listing(`${SOURCE_URL}?page=2`, [markdownUrl, failedUrl])],
        failures: [],
        nextCursor: "page-3",
      },
      {
        status: "completed",
        documents: [listing(`${SOURCE_URL}?page=3`, [htmlUrl]), listing(pdfUrl, [])],
        failures: [],
        nextCursor: null,
      },
    ];
    const ports: ScrapeAcquisitionPorts = {
      firecrawl: {
        scrape: vi.fn(),
        startCrawl: vi.fn().mockResolvedValue({ jobId: "fc-ppid" }),
        getJobPage: vi.fn(async (_operation, _jobId, cursor) => pages[cursor === "page-2" ? 1 : cursor === "page-3" ? 2 : 0]),
        map: vi.fn(),
        cancel: vi.fn(),
      } as unknown as ScrapeAcquisitionPorts["firecrawl"],
      persistAcquiredDocument: vi.fn().mockResolvedValue(undefined),
      acquireDocument,
      persistDiscovery: vi.fn().mockResolvedValue(undefined),
      persistSafeFailure: vi.fn().mockResolvedValue(undefined),
      finishAcquisition: vi.fn().mockResolvedValue(undefined),
      renewLease: vi.fn().mockResolvedValue({ cancelRequestedAt: null }),
      validatePublicUrl: vi.fn().mockImplementation(async (url: string) => new URL(url)),
      now: vi.fn(() => new Date("2026-08-07T00:00:00.000Z")),
    };

    const attempt = attemptFixture();
    await processClaimedAttempt(attempt, ports, new AbortController().signal);

    expect(ports.firecrawl.startCrawl).toHaveBeenCalledWith(
      expect.objectContaining({ excludePaths: ["/dokumen/*"] }),
      expect.any(AbortSignal),
    );
    expect(ports.firecrawl.getJobPage).toHaveBeenCalledWith("crawl", "fc-ppid", null, expect.any(AbortSignal));
    expect(ports.firecrawl.getJobPage).toHaveBeenCalledWith("crawl", "fc-ppid", "page-2", expect.any(AbortSignal));
    expect(ports.firecrawl.getJobPage).toHaveBeenCalledWith("crawl", "fc-ppid", "page-3", expect.any(AbortSignal));
    expect(fetchAsset).toHaveBeenCalledTimes(6);
    const persistedDocuments = (ports.persistAcquiredDocument as ReturnType<typeof vi.fn>).mock.calls
      .map(([value]) => value.document as FirecrawlDocument);
    expect(persistedDocuments.filter((value) => value.finalUrl.includes("/dokumen/") && !value.finalUrl.includes("dokumen-publik"))).toHaveLength(4);
    expect(ports.persistSafeFailure).toHaveBeenCalledWith(expect.objectContaining({ canonicalUrl: legacyUrl, retryable: false }));
    expect(ports.persistSafeFailure).toHaveBeenCalledWith(expect.objectContaining({ canonicalUrl: failedUrl, retryable: false }));
    expect(ports.finishAcquisition).toHaveBeenCalledWith("job-ppid", { nextState: "needs_review" });
    expect(attempt.requestOptions).toMatchObject({ autoPublish: true });
    expect(parseClient.createParseJob).toHaveBeenCalledTimes(3);
  });

  it("bypasses Firecrawl when a PPID document is requested directly", async () => {
    const attempt = attemptFixture();
    if (!("scrape" in attempt.requestOptions)) throw new Error("expected crawl options");
    const documentUrl = "https://ppid.bojonegorokab.go.id/dokumen/policy/download";
    const directAttempt: ClaimedScrapeAttempt = {
      ...attempt,
      operation: "scrape",
      sourceUrl: documentUrl,
      requestOptions: attempt.requestOptions.scrape,
      firecrawlJobId: null,
    };
    const document = listing(documentUrl, []);
    const acquireDocument = vi.fn().mockResolvedValue(document);
    const scrape = vi.fn();
    const persistAcquiredDocument = vi.fn().mockResolvedValue(undefined);
    const ports: ScrapeAcquisitionPorts = {
      firecrawl: { scrape } as unknown as ScrapeAcquisitionPorts["firecrawl"],
      persistAcquiredDocument,
      acquireDocument,
      persistDiscovery: vi.fn().mockResolvedValue(undefined),
      persistSafeFailure: vi.fn().mockResolvedValue(undefined),
      finishAcquisition: vi.fn().mockResolvedValue(undefined),
      renewLease: vi.fn().mockResolvedValue({ cancelRequestedAt: null }),
      validatePublicUrl: vi.fn().mockImplementation(async (url: string) => new URL(url)),
      now: vi.fn(() => new Date("2026-08-07T00:00:00.000Z")),
    };

    await processClaimedAttempt(directAttempt, ports, new AbortController().signal);

    expect(acquireDocument).toHaveBeenCalledWith(expect.objectContaining({ url: documentUrl }));
    expect(scrape).not.toHaveBeenCalled();
    expect(persistAcquiredDocument).toHaveBeenCalledWith(expect.objectContaining({ document }));
    expect(ports.finishAcquisition).toHaveBeenCalledWith("job-ppid", { nextState: "needs_review" });
  });
});
