import { describe, expect, it, vi } from "vitest";
import { processClaimedAttempt, persistAcquiredDocument } from "@/lib/web-scraping/pipeline";
import { validateRetainedJobOptions } from "@/lib/web-scraping/worker-repository";
import { clampOptionsForExecution } from "@/lib/web-scraping/job-policy";
import type {
  ClaimedScrapeAttempt,
  ScrapeAcquisitionPorts,
  LegacyBatchJobOptions,
} from "@/lib/web-scraping/worker-types";
import type { PersistAcquiredDocumentPorts } from "@/lib/web-scraping/pipeline";
import type {
  FirecrawlDocument,
  FirecrawlDiscovery,
  FirecrawlJobPage,
} from "@/lib/firecrawl/contracts";
import type { ScrapeJobRequestOptions } from "@/lib/web-scraping/job-schema";

vi.mock("@/lib/web-scraping/url-policy", () => ({
  assertUrlAllowed: vi.fn().mockResolvedValue({
    canonicalUrl: "https://example.go.id/doc",
    hostname: "example.go.id",
    addresses: [{ address: "1.1.1.1", family: 4 }],
  }),
  canonicalizeUrl: vi.fn().mockImplementation((url: string) => url),
}));

function scrapeOptions(overrides: Partial<ScrapeJobRequestOptions> = {}): ScrapeJobRequestOptions {
  return {
    additionalFormats: ["html"],
    onlyMainContent: true,
    includeSelectors: [],
    excludeSelectors: [],
    waitMs: 0,
    timeoutMs: 30_000,
    mobile: false,
    blockAds: true,
    parsePdf: true,
    attributes: [],
    ...overrides,
  };
}

function crawlOptions(overrides: Record<string, unknown> = {}): ScrapeJobRequestOptions {
  return {
    includePaths: [],
    excludePaths: [],
    maxPathDepth: 2,
    maxDiscoveryDepth: 2,
    limit: 100,
    sitemap: "include",
    ignoreQueryParameters: false,
    allowedSubdomains: [],
    scrape: scrapeOptions(),
    ...overrides,
  } as ScrapeJobRequestOptions;
}

function mapOptions(overrides: Record<string, unknown> = {}): ScrapeJobRequestOptions {
  return {
    search: "",
    sitemap: "include",
    includeSubdomains: false,
    limit: 100,
    timeoutMs: 30_000,
    ...overrides,
  };
}

const SPACE = "00000000-0000-4000-8000-0000000000aa";
const INSTITUTION = "00000000-0000-4000-8000-000000000010";

function attemptFixture(
  operation: "scrape" | "crawl" | "map",
  overrides: Partial<ClaimedScrapeAttempt> = {},
): ClaimedScrapeAttempt {
  const requestOptions =
    operation === "scrape"
      ? scrapeOptions()
      : operation === "crawl"
        ? crawlOptions()
        : mapOptions();
  return {
    jobId: "job-1",
    attemptId: "attempt-1",
    attempt: 1,
    spaceId: SPACE,
    ownerScope: "institution",
    institutionId: INSTITUTION,
    ownerPrefix: INSTITUTION,
    operation,
    sourceUrl: "https://example.go.id/beranda",
    requestOptions,
    firecrawlJobId: null,
    cancelRequestedAt: null,
    leaseOwner: "worker-1",
    maxAutomaticRetries: 2,
    ...overrides,
  };
}

function makeDoc(overrides: Partial<FirecrawlDocument> = {}): FirecrawlDocument {
  return {
    sourceUrl: "https://example.go.id/beranda",
    finalUrl: "https://example.go.id/beranda",
    title: "Beranda",
    publicationDate: null,
    markdown: "# Beranda",
    html: "<html><body><h1>Beranda</h1></body></html>",
    rawHtml: null,
    links: [],
    images: [],
    screenshot: null,
    attributes: [],
    metadata: {},
    ...overrides,
  };
}

function portsFixture(): ScrapeAcquisitionPorts {
  return {
    firecrawl: {
      scrape: vi.fn(),
      startCrawl: vi.fn(),
      getJobPage: vi.fn(),
      map: vi.fn(),
      cancel: vi.fn(),
      startBatch: vi.fn(),
    } as unknown as ScrapeAcquisitionPorts["firecrawl"],
    persistAcquiredDocument: vi.fn().mockResolvedValue(undefined),
    acquireDocument: vi.fn(),
    persistDiscovery: vi.fn().mockResolvedValue(undefined),
    persistSafeFailure: vi.fn().mockResolvedValue(undefined),
    finishAcquisition: vi.fn().mockResolvedValue(undefined),
    renewLease: vi.fn().mockResolvedValue({ cancelRequestedAt: null }),
    validatePublicUrl: vi.fn().mockImplementation(async (url: string) => new URL(url)),
    now: vi.fn(() => new Date("2026-07-25T12:00:00.000Z")),
  };
}

function completeCrawlPage(documents: FirecrawlDocument[]): FirecrawlJobPage {
  return {
    status: "completed",
    documents,
    failures: [],
    nextCursor: null,
  };
}

describe("processClaimedAttempt", () => {
  it("scrapes the source and persists markdown plus only the requested optional formats", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("scrape", {
      requestOptions: scrapeOptions({ additionalFormats: ["html"] }),
    });
    const doc = makeDoc({ html: "<html><body>X</body></html>", rawHtml: "<raw/>" });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(doc);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.scrape).toHaveBeenCalledWith(
      expect.objectContaining({ url: claimed.sourceUrl, formats: ["markdown", "html"] }),
      expect.any(AbortSignal),
    );
    expect(
      (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mock.calls[0][0].formats,
    ).not.toContain("rawHtml");
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: claimed, document: doc }),
    );
    expect(ports.persistDiscovery).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });

  it("polls every crawl page, preserves successes beside partial failures, and records failed canonical URLs", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      firecrawlJobId: "fc-1",
      sourceUrl: "https://example.go.id",
    });
    const doc1 = makeDoc({ finalUrl: "https://example.go.id/a" });
    const doc2 = makeDoc({ finalUrl: "https://example.go.id/b" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        status: "scraping",
        documents: [doc1],
        failures: [
          { url: "https://example.go.id/dead", code: "PLAYWRIGHT_TIMEOUT", retryable: true },
        ],
        nextCursor: "cursor-1",
      })
      .mockResolvedValueOnce(completeCrawlPage([doc2]));
    (ports.persistAcquiredDocument as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("NORMALIZATION_FAILED"));

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.getJobPage).toHaveBeenCalledTimes(2);
    expect(ports.firecrawl.startCrawl).not.toHaveBeenCalled();
    expect(ports.persistAcquiredDocument).toHaveBeenCalledTimes(2);
    expect(ports.persistSafeFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        canonicalUrl: "https://example.go.id/dead",
        retryable: true,
      }),
    );
    expect(ports.persistSafeFailure).toHaveBeenCalledWith(
      expect.objectContaining({ canonicalUrl: "https://example.go.id/b" }),
    );
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });

  it("uses bounded scrape link discovery for PPID document listings", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik",
      firecrawlJobId: null,
    });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(
      makeDoc({
        sourceUrl: claimed.sourceUrl,
        finalUrl: claimed.sourceUrl,
      }),
    );

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.scrape).toHaveBeenCalledWith(
      expect.objectContaining({
        url: claimed.sourceUrl,
        formats: expect.arrayContaining(["links"]),
      }),
      expect.any(AbortSignal),
    );
    expect(ports.firecrawl.startCrawl).not.toHaveBeenCalled();
    expect(ports.persistAcquiredDocument).not.toHaveBeenCalled();
  });

  it("asks a PPID news Crawl for images as well as links", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
      firecrawlJobId: null,
    });
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({
      jobId: "fc-news",
    });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(
      completeCrawlPage([]),
    );

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.startCrawl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: claimed.sourceUrl,
        scrape: expect.objectContaining({ formats: expect.arrayContaining(["links", "images"]) }),
      }),
      expect.any(AbortSignal),
    );
  });

  it("asks a PPID DIP setiap-saat Crawl for HTML so list rows are normalized", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/dip/setiap-saat",
      firecrawlJobId: null,
    });
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({
      jobId: "fc-dip-setiap-saat",
    });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(
      completeCrawlPage([]),
    );

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.startCrawl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: claimed.sourceUrl,
        scrape: expect.objectContaining({ formats: expect.arrayContaining(["links", "html"]) }),
      }),
      expect.any(AbortSignal),
    );
  });

  it("fetches a PPID Office download link even when Firecrawl only returns the listing page", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik",
      firecrawlJobId: "fc-1",
    });
    const listing = makeDoc({
      finalUrl: claimed.sourceUrl,
      links: [
        "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
        "https://other.example/dokumen/nope/download",
      ],
    });
    const office = makeDoc({
      sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
      finalUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
      title: "SOP",
      markdown: "# SOP",
    });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(listing);
    (ports.acquireDocument as ReturnType<typeof vi.fn>).mockResolvedValue(office);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.acquireDocument).toHaveBeenCalledTimes(1);
    expect(ports.acquireDocument).toHaveBeenCalledWith({
      attempt: claimed,
      url: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
      signal: expect.any(AbortSignal),
    });
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: claimed, document: office }),
    );
    expect(ports.acquireDocument).not.toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining("other.example") }),
    );
  });

  it("fetches a PPID regulation download link even when Firecrawl only returns the listing page", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/regulasi",
      firecrawlJobId: "fc-regulasi",
    });
    const listing = makeDoc({
      finalUrl: claimed.sourceUrl,
      links: ["https://ppid.bojonegorokab.go.id/regulasi/20/download"],
    });
    const regulation = makeDoc({
      sourceUrl: "https://ppid.bojonegorokab.go.id/regulasi/20/download",
      finalUrl: "https://ppid.bojonegorokab.go.id/regulasi/20/download",
      title: "Regulasi",
      markdown: "# Regulasi",
    });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(listing);
    (ports.acquireDocument as ReturnType<typeof vi.fn>).mockResolvedValue(regulation);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.acquireDocument).toHaveBeenCalledWith({
      attempt: claimed,
      url: "https://ppid.bojonegorokab.go.id/regulasi/20/download",
      signal: expect.any(AbortSignal),
    });
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: claimed, document: regulation }),
    );
  });

  it("uses bounded scrape link discovery for PPID regulation listings", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/regulasi",
      firecrawlJobId: null,
    });
    const downloadUrl = "https://ppid.bojonegorokab.go.id/regulasi/20/download";
    const listing = makeDoc({
      sourceUrl: claimed.sourceUrl,
      finalUrl: claimed.sourceUrl,
      links: [downloadUrl],
    });
    const regulation = makeDoc({
      sourceUrl: downloadUrl,
      finalUrl: downloadUrl,
      title: "Regulasi",
      markdown: "# Regulasi",
    });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(listing);
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("crawl must not be started for PPID document listings"),
    );
    (ports.acquireDocument as ReturnType<typeof vi.fn>).mockResolvedValue(regulation);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.scrape).toHaveBeenCalledWith(
      expect.objectContaining({
        url: claimed.sourceUrl,
        formats: expect.arrayContaining(["markdown", "links"]),
      }),
      expect.any(AbortSignal),
    );
    expect(ports.firecrawl.startCrawl).not.toHaveBeenCalled();
    expect(ports.persistAcquiredDocument).toHaveBeenCalledTimes(1);
    expect(ports.acquireDocument).toHaveBeenCalledWith({
      attempt: claimed,
      url: downloadUrl,
      signal: expect.any(AbortSignal),
    });
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: claimed, document: regulation }),
    );
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });

  it("recovers a PPID download from a listing scrape", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik",
      firecrawlJobId: "fc-1",
    });
    const directUrl = "https://ppid.bojonegorokab.go.id/dokumen/policy/download";
    const office = makeDoc({ sourceUrl: directUrl, finalUrl: directUrl, markdown: "# Policy" });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(
      makeDoc({
        sourceUrl: claimed.sourceUrl,
        finalUrl: claimed.sourceUrl,
        links: [directUrl],
      }),
    );
    (ports.acquireDocument as ReturnType<typeof vi.fn>).mockResolvedValue(office);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.acquireDocument).toHaveBeenCalledOnce();
    expect(ports.persistSafeFailure).not.toHaveBeenCalledWith(
      expect.objectContaining({ canonicalUrl: directUrl }),
    );
  });

  it("finishes a crawl attempt when Firecrawl rejects the start request", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl");
    const rejected = Object.assign(new Error("Firecrawl rejected the crawl"), {
      code: "FIRECRAWL_REJECTED",
      retryable: false,
    });
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockRejectedValue(rejected);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.persistSafeFailure).toHaveBeenCalledWith({
      attemptId: claimed.attemptId,
      canonicalUrl: claimed.sourceUrl,
      code: "FIRECRAWL_REJECTED",
      retryable: false,
    });
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "failed" }),
    );
  });

  it("enforces maximum path depth on returned crawl documents", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", {
      firecrawlJobId: "fc-1",
      requestOptions: crawlOptions({ maxPathDepth: 0 }),
    });
    const root = makeDoc({ finalUrl: "https://example.go.id/beranda" });
    const child = makeDoc({
      sourceUrl: "https://example.go.id/beranda/detail",
      finalUrl: "https://example.go.id/beranda/detail",
    });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(
      completeCrawlPage([root, child]),
    );

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.persistAcquiredDocument).toHaveBeenCalledTimes(1);
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ document: root }),
    );
    expect(ports.persistAcquiredDocument).not.toHaveBeenCalledWith(
      expect.objectContaining({ document: child }),
    );
  });

  it("resumes an in-flight crawl without starting a new Firecrawl job", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", { firecrawlJobId: "existing-fc" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(
      completeCrawlPage([makeDoc()]),
    );

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.startCrawl).not.toHaveBeenCalled();
    expect(ports.firecrawl.getJobPage).toHaveBeenCalledWith(
      "crawl",
      "existing-fc",
      null,
      expect.any(AbortSignal),
    );
  });

  it("stops polling when completed reaches total even while the crawl still reports scraping", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", { firecrawlJobId: "fc-1" });
    const doc = makeDoc();
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        status: "scraping",
        documents: [doc],
        failures: [],
        nextCursor: "cursor-1",
        total: 1,
        completed: 1,
      })
      .mockResolvedValueOnce(completeCrawlPage([makeDoc()]));

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.getJobPage).toHaveBeenCalledTimes(1);
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ document: doc }),
    );
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });

  it("persists only discovery results for Map and requests purge once durable", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("map");
    const discoveries: FirecrawlDiscovery[] = [
      { url: "https://example.go.id/a", title: "A", description: null },
      { url: "https://example.go.id/b", title: "B", description: "Desc" },
    ];
    (ports.firecrawl.map as ReturnType<typeof vi.fn>).mockResolvedValue(discoveries);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.map).toHaveBeenCalledOnce();
    expect(ports.persistDiscovery).toHaveBeenCalledTimes(2);
    expect(ports.persistAcquiredDocument).not.toHaveBeenCalled();
    expect(ports.persistSafeFailure).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "purging" }),
    );
  });

  it("records cancellation intent before cancelling the Firecrawl job while a lease is running", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", { firecrawlJobId: "fc-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "scraping",
      documents: [],
      failures: [],
      nextCursor: null,
    });
    (ports.renewLease as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValue({ cancelRequestedAt: "2026-07-25T12:00:00.000Z" });

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.cancel).toHaveBeenCalledWith("crawl", "fc-1", expect.any(AbortSignal));
    expect(ports.persistAcquiredDocument).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "cancelled" }),
    );
  });

  it("cancels the remote Firecrawl job with a live signal, never the already-aborted lease-observation signal", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", { firecrawlJobId: "fc-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "scraping",
      documents: [],
      failures: [],
      nextCursor: null,
    });
    (ports.renewLease as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValue({ cancelRequestedAt: "2026-07-25T12:00:00.000Z" });

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    const cancel = ports.firecrawl.cancel as ReturnType<typeof vi.fn>;
    expect(cancel).toHaveBeenCalledWith("crawl", "fc-1", expect.any(AbortSignal));
    const cancelSignal = cancel.mock.calls[0][2] as AbortSignal;
    expect(cancelSignal.aborted).toBe(false);
    expect(cancelSignal.reason).toBeUndefined();
  });

  it("stops all writes when the attempt lease is lost", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("crawl", { firecrawlJobId: "fc-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(
      completeCrawlPage([makeDoc()]),
    );
    (ports.renewLease as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockRejectedValueOnce(new Error("WEB_SCRAPE_LEASE_LOST"));

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.persistAcquiredDocument).not.toHaveBeenCalled();
    expect(ports.persistSafeFailure).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).not.toHaveBeenCalled();
  });

  it("retries dependency failures inside the attempt before succeeding", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("scrape");
    const doc = makeDoc();
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("FIRECRAWL_UNAVAILABLE"))
      .mockRejectedValueOnce(new Error("FIRECRAWL_UNAVAILABLE"))
      .mockResolvedValue(doc);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.scrape).toHaveBeenCalledTimes(3);
    expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(
      expect.objectContaining({ document: doc }),
    );
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });

  it("records a retryable failure and fails the job when dependency retries are exhausted", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("scrape");
    const unavailable = Object.assign(new Error("Firecrawl tidak tersedia"), {
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockRejectedValue(unavailable);

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.scrape).toHaveBeenCalledTimes(3);
    expect(ports.persistSafeFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        canonicalUrl: "https://example.go.id/beranda",
        code: "FIRECRAWL_UNAVAILABLE",
        retryable: true,
      }),
    );
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "failed" }),
    );
  });

  it("never passes worker-memory counts to finishAcquisition; counts come from the database", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("scrape");
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc());

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    const calls = (ports.finishAcquisition as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ nextState: "needs_review" });
  });

  it("never calls candidate ingestion even when a legacy-compatible port is present", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture("scrape");
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc());
    const candidateIngest = vi.fn();
    const legacyCompatiblePorts = { ...ports, candidate: { ingest: candidateIngest } };

    await processClaimedAttempt(claimed, legacyCompatiblePorts, AbortSignal.timeout(5_000));

    expect(candidateIngest).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "needs_review" }),
    );
  });
});

describe("validateRetainedJobOptions", () => {
  it("parses normal user-created retained options", () => {
    const parsed = validateRetainedJobOptions({ operation: "scrape", options: scrapeOptions() });
    expect(parsed).toEqual(scrapeOptions());
  });

  it("parses legacy batch retained options through the internal legacy schema", () => {
    const parsed = validateRetainedJobOptions({
      operation: "crawl",
      options: {
        legacyBatch: true,
        urls: ["https://example.go.id/1", "https://example.go.id/2"],
        scrape: scrapeOptions(),
      },
    }) as LegacyBatchJobOptions;
    expect(parsed.legacyBatch).toBe(true);
    expect(parsed.urls).toHaveLength(2);
    expect(parsed.scrape.additionalFormats).toEqual(["html"]);
  });

  it("rejects stale retained options that violate the current policy before Retry executes", () => {
    expect(() =>
      validateRetainedJobOptions({
        operation: "scrape",
        options: { apiKey: "secret", baseUrl: "https://evil.invalid", onlyMainContent: true },
      }),
    ).toThrow();

    expect(() =>
      validateRetainedJobOptions({
        operation: "scrape",
        options: { onlyMainContent: true },
      }),
    ).toThrow();

    expect(() =>
      validateRetainedJobOptions({
        operation: "map",
        options: {
          search: "",
          sitemap: "include",
          includeSubdomains: false,
          limit: 10,
          timeoutMs: 5_000,
          ignoreQueryParameters: true,
        },
      }),
    ).toThrow();
  });

  it("clamps oversized retained options down to current limits, never expanding them", () => {
    const clamped = clampOptionsForExecution({
      additionalFormats: [],
      onlyMainContent: true,
      includeSelectors: Array.from({ length: 200 }, (_, index) => `sel-${index}`),
      excludeSelectors: Array.from({ length: 200 }, (_, index) => `ex-${index}`),
      waitMs: 0,
      timeoutMs: 30_000,
      mobile: false,
      blockAds: true,
      parsePdf: true,
      attributes: [],
    });
    expect(clamped.includeSelectors.length).toBeLessThanOrEqual(50);
    expect(clamped.excludeSelectors.length).toBeLessThanOrEqual(50);
  });
});

describe("persistAcquiredDocument", () => {
  function persistDeps(
    overrides: Partial<PersistAcquiredDocumentPorts> = {},
  ): PersistAcquiredDocumentPorts {
    return {
      validatePublicUrl: vi.fn().mockImplementation(async (url: string) => new URL(url)),
      normalize: vi.fn().mockReturnValue({
        markdown: "# Beranda",
        rawChecksum: "a".repeat(64),
        normalizedChecksum: "b".repeat(64),
      }),
      downloadScreenshot: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      upsertPage: vi.fn().mockResolvedValue({ itemId: "item-1" }),
      createResult: vi.fn().mockResolvedValue({ resultId: "result-1", outcome: "created" }),
      storeArtifact: vi.fn().mockResolvedValue(undefined),
      transitionToNeedsReview: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  it("revalidates the redirect/source URL, links, and images and drops invalid references", async () => {
    const claimed = attemptFixture("scrape", {
      requestOptions: scrapeOptions({ additionalFormats: ["html", "screenshot"] }),
    });
    const doc = makeDoc({
      finalUrl: "https://example.go.id/final",
      links: ["https://example.go.id/ok", "https://example.go.id/bad-link"],
      images: ["https://example.go.id/img.png", "https://example.go.id/bad-img"],
      screenshot: "https://example.go.id/shot.png",
    });
    const validatePublicUrl = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("bad")) throw new Error("URL_DOMAIN");
      return new URL(url);
    });
    const deps = persistDeps({ validatePublicUrl });

    await persistAcquiredDocument(
      { attempt: claimed, document: doc, signal: new AbortController().signal },
      deps,
    );

    expect(validatePublicUrl).toHaveBeenCalledWith("https://example.go.id/final", []);
    expect(deps.createResult).toHaveBeenCalledWith(
      expect.objectContaining({
        links: ["https://example.go.id/ok"],
        images: ["https://example.go.id/img.png"],
      }),
    );
  });

  it("downloads a screenshot URL through the public-document policy and never persists the remote URL", async () => {
    const claimed = attemptFixture("scrape", {
      requestOptions: scrapeOptions({ additionalFormats: ["screenshot"] }),
    });
    const doc = makeDoc({ screenshot: "https://example.go.id/shot.png" });
    const bytes = new Uint8Array([9, 9, 9]);
    const downloadScreenshot = vi.fn().mockResolvedValue(bytes);
    const deps = persistDeps({ downloadScreenshot });
    const { createHash } = await import("node:crypto");

    await persistAcquiredDocument(
      { attempt: claimed, document: doc, signal: new AbortController().signal },
      deps,
    );

    expect(downloadScreenshot).toHaveBeenCalledWith(
      "https://example.go.id/shot.png",
      expect.any(AbortSignal),
    );
    expect(deps.storeArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        format: "screenshot",
        checksum: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    const stored = (deps.storeArtifact as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0].format,
    );
    expect(stored).not.toContain("screenshot-url");
    expect(deps.createResult).toHaveBeenCalledWith(
      expect.objectContaining({
        availableArtifacts: ["markdown", "screenshot"],
      }),
    );
  });

  it("stores markdown plus only the requested optional formats as durable artifacts", async () => {
    const claimed = attemptFixture("scrape", {
      requestOptions: scrapeOptions({ additionalFormats: ["html"] }),
    });
    const doc = makeDoc({
      html: "<p>x</p>",
      rawHtml: "<raw/>",
      screenshot: "https://example.go.id/shot.png",
    });
    const deps = persistDeps();

    await persistAcquiredDocument(
      { attempt: claimed, document: doc, signal: new AbortController().signal },
      deps,
    );

    const stored = (deps.storeArtifact as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0].format,
    );
    expect(stored).toEqual(["markdown", "html"]);
    expect(deps.createResult).toHaveBeenCalledWith(
      expect.objectContaining({
        availableArtifacts: ["markdown", "html"],
      }),
    );
    expect(deps.transitionToNeedsReview).toHaveBeenCalledWith("result-1", claimed.leaseOwner);
  });

  it("stores no artifacts and does not transition when the result was checksum-deduplicated", async () => {
    const claimed = attemptFixture("scrape", {
      requestOptions: scrapeOptions({ additionalFormats: ["html"] }),
    });
    const doc = makeDoc({ html: "<p>x</p>" });
    const storeArtifact = vi.fn().mockResolvedValue(undefined);
    const transitionToNeedsReview = vi.fn().mockResolvedValue(undefined);
    const deps = persistDeps({
      createResult: vi
        .fn()
        .mockResolvedValue({ resultId: "existing-indexed", outcome: "deduplicated" }),
      storeArtifact,
      transitionToNeedsReview,
    });

    await persistAcquiredDocument(
      { attempt: claimed, document: doc, signal: new AbortController().signal },
      deps,
    );

    expect(storeArtifact).not.toHaveBeenCalled();
    expect(transitionToNeedsReview).not.toHaveBeenCalled();
  });
});
