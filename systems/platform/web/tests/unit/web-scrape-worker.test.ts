import { describe, expect, it, vi } from "vitest";
import { processScrapeRun, collectDocuments } from "@/lib/web-scraping/pipeline";
import type { ClaimedScrapeRun, WorkerPorts, RunSummary, PreparedCandidate, AcquiredDocument } from "@/lib/web-scraping/worker-types";
import type { CandidateArtifact, ScrapeOperation } from "@/lib/web-scraping/types";
import type { FirecrawlDocument, FirecrawlDiscovery, FirecrawlJobPage } from "@/lib/firecrawl/contracts";
import type { AcquiredAsset } from "@/lib/web-scraping/assets";

vi.mock("@/lib/web-scraping/url-policy", () => ({
  assertUrlAllowed: vi.fn().mockResolvedValue({ canonicalUrl: "https://example.com/doc", hostname: "example.com", addresses: [{ address: "1.1.1.1", family: 4 }] }),
  canonicalizeUrl: vi.fn().mockImplementation((url: string) => url),
}));

function workerPortsFixture(): WorkerPorts & { _mocks: Record<string, ReturnType<typeof vi.fn>> } {
  const mocks: Record<string, ReturnType<typeof vi.fn>> = {};
  const f = <T extends (...args: unknown[]) => unknown>(key: string): T => {
    const mock = vi.fn<T>();
    mocks[key] = mock;
    return mock as T;
  };

  return {
    _mocks: mocks,
    firecrawl: {
      scrape: f("firecrawl.scrape"),
      map: f("firecrawl.map"),
      startBatch: f("firecrawl.startBatch"),
      startCrawl: f("firecrawl.startCrawl"),
      getJobPage: f("firecrawl.getJobPage"),
      cancel: f("firecrawl.cancel"),
    },
    assets: {
      fetch: f("assets.fetch"),
    },
    database: {
      setRunState: f("database.setRunState"),
      upsertDiscovery: f("database.upsertDiscovery"),
      findChecksum: f("database.findChecksum"),
      recordSkipped: f("database.recordSkipped"),
      createRevision: f("database.createRevision"),
      markReady: f("database.markReady"),
      markItemFailed: f("database.markItemFailed"),
      completeRun: f("database.completeRun"),
    },
    storage: {
      prepare: f("storage.prepare"),
      persist: f("storage.persist"),
      persistDerivative: f("storage.persistDerivative"),
    },
    candidate: {
      ingest: f("candidate.ingest"),
    },
  } as unknown as WorkerPorts & { _mocks: Record<string, ReturnType<typeof vi.fn>> };
}

const TEST_NOW = "2026-07-25T12:00:00.000Z";

function runFixture(operation: ScrapeOperation, overrides: Partial<ClaimedScrapeRun> = {}): ClaimedScrapeRun {
  return {
    id: "run-1",
    institutionId: "inst-1",
    configId: "cfg-1",
    targetAgentId: "agent-1",
    operation,
    seedUrls: ["https://example.com"],
    inputUrls: null,
    allowedDomains: ["example.com"],
    includePaths: [],
    excludePaths: [],
    maxPages: null,
    maxDepth: null,
    maxItems: null,
    maxDocumentBytes: 10_485_760,
    oldestContentDate: null,
    assetTypes: [],
    noiseSelectors: [],
    candidateRetentionDays: 30,
    firecrawlJobId: null,
    cancelRequestedAt: null,
    attempt: 1,
    maxAttempts: 3,
    ...overrides,
  };
}

function makeDoc(overrides: Partial<FirecrawlDocument> = {}): FirecrawlDocument {
  return {
    sourceUrl: "https://example.com/doc",
    finalUrl: "https://example.com/doc",
    title: "Test Document",
    publicationDate: null,
    markdown: "# Test",
    html: "<html><body>Test</body></html>",
    links: [],
    metadata: {},
    ...overrides,
  };
}

describe("processScrapeRun", () => {
  describe("scrape, batch_scrape, crawl", () => {
    it.each(["scrape", "batch_scrape", "crawl"] as const)(
      "processes documents and skips unchanged checksums for %s",
      async (operation) => {
        const ports = workerPortsFixture();
        const run = runFixture(operation);

        const doc = makeDoc({ publicationDate: "2026-07-24T00:00:00.000Z" });
        const prepared: PreparedCandidate = {
          mediaType: "text/markdown",
          rawBytes: new TextEncoder().encode("<html>Test</html>"),
          normalizedBytes: new TextEncoder().encode("# Test"),
          candidateBytes: new TextEncoder().encode("# Test"),
          rawChecksum: "raw-hash",
          normalizedChecksum: "norm-hash",
          byteSize: 6,
          extension: "md",
        };
        const artifact: CandidateArtifact = {
          originalStorageKey: "orig/key",
          normalizedStorageKey: "norm/key",
          derivativeStorageKey: null,
          mediaType: "text/markdown",
          rawChecksum: "raw-hash",
          normalizedChecksum: "norm-hash",
          byteSize: 6,
        };

        ports.database.findChecksum = vi.fn().mockResolvedValue(false);
        ports.database.createRevision = vi.fn().mockResolvedValue({
          revisionId: "rev-1",
          workspaceKey: "ws-key",
          documentKey: "doc-key",
          artifact,
        });
        ports.database.markReady = vi.fn().mockResolvedValue(undefined);
        ports.database.completeRun = vi.fn().mockResolvedValue(undefined);
        ports.database.upsertDiscovery = vi.fn().mockResolvedValue({ itemId: "item-1" });
        ports.database.recordSkipped = vi.fn().mockResolvedValue(undefined);
        ports.storage.prepare = vi.fn().mockResolvedValue(prepared);
        ports.storage.persist = vi.fn().mockResolvedValue(undefined);
        ports.storage.persistDerivative = vi.fn().mockResolvedValue(undefined);
        ports.candidate.ingest = vi.fn().mockResolvedValue({
          workspaceKey: "ws-key",
          documentKey: "doc-key",
          pipelineHash: "pipeline-hash",
          derivativeBytes: null,
        });

        if (operation === "scrape") {
          (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(doc);
        } else if (operation === "batch_scrape") {
          const jobPage: FirecrawlJobPage = {
            status: "completed",
            total: 1,
            completed: 1,
            documents: [doc],
            failures: [],
            nextCursor: null,
          };
          (ports.firecrawl.startBatch as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "fc-job-1" });
          (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(jobPage);
        } else {
          const jobPage: FirecrawlJobPage = {
            status: "completed",
            total: 1,
            completed: 1,
            documents: [doc],
            failures: [],
            nextCursor: null,
          };
          (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "fc-job-1" });
          (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(jobPage);
        }

        const summary = await processScrapeRun(run, ports, new AbortController().signal);

        expect(summary.fetched).toBe(1);
        expect(summary.processed).toBe(1);
        expect(summary.unchanged).toBe(0);
        expect(summary.failed).toBe(0);

        expect(ports.database.upsertDiscovery).toHaveBeenCalled();
        expect(ports.storage.prepare).toHaveBeenCalled();
        expect(ports.database.findChecksum).toHaveBeenCalled();
        expect(ports.database.createRevision).toHaveBeenCalled();
        expect(ports.storage.persist).toHaveBeenCalled();
        expect(ports.candidate.ingest).toHaveBeenCalled();
        expect(ports.database.markReady).toHaveBeenCalled();

        expect(ports.database.recordSkipped).not.toHaveBeenCalled();
      },
    );

    it("skips documents with unchanged checksum", async () => {
      const ports = workerPortsFixture();
      const run = runFixture("scrape");

      (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc());
      ports.database.upsertDiscovery = vi.fn().mockResolvedValue({ itemId: "item-1" });
      ports.storage.prepare = vi.fn().mockResolvedValue({
        mediaType: "text/markdown",
        rawBytes: new Uint8Array(),
        normalizedBytes: new Uint8Array(),
        candidateBytes: new Uint8Array(),
        rawChecksum: "raw",
        normalizedChecksum: "norm",
        byteSize: 0,
        extension: "md",
      });
      ports.database.findChecksum = vi.fn().mockResolvedValue(true);
      ports.database.recordSkipped = vi.fn().mockResolvedValue(undefined);
      ports.database.completeRun = vi.fn().mockResolvedValue(undefined);

      const summary = await processScrapeRun(run, ports, new AbortController().signal);

      expect(summary.fetched).toBe(1);
      expect(summary.unchanged).toBe(1);
      expect(ports.database.recordSkipped).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "UNCHANGED" }),
      );
      expect(ports.database.createRevision).not.toHaveBeenCalled();
      expect(ports.candidate.ingest).not.toHaveBeenCalled();
    });
  });

  describe("map", () => {
    it("stores discoveries without storage or candidate work", async () => {
      const ports = workerPortsFixture();
      const run = runFixture("map");

      const discoveries: FirecrawlDiscovery[] = [
        { url: "https://example.com/page1", title: "Page 1", description: null },
        { url: "https://example.com/page2", title: "Page 2", description: "Desc" },
      ];
      (ports.firecrawl.map as ReturnType<typeof vi.fn>).mockResolvedValue(discoveries);
      ports.database.upsertDiscovery = vi.fn().mockResolvedValue({ itemId: "discovery-1" });
      ports.database.completeRun = vi.fn().mockResolvedValue(undefined);

      const summary = await processScrapeRun(run, ports, new AbortController().signal);

      expect(summary.discovered).toBe(2);
      expect(ports.firecrawl.map).toHaveBeenCalledOnce();
      expect(ports.database.upsertDiscovery).toHaveBeenCalledTimes(2);
      expect(ports.database.completeRun).toHaveBeenCalledOnce();

      expect(ports.storage.prepare).not.toHaveBeenCalled();
      expect(ports.storage.persist).not.toHaveBeenCalled();
      expect(ports.candidate.ingest).not.toHaveBeenCalled();
      expect(ports.database.createRevision).not.toHaveBeenCalled();
    });
  });
});

describe("collectDocuments", () => {
  it("returns a single document for scrape", async () => {
    const ports = workerPortsFixture();
    const doc = makeDoc();
    (ports.firecrawl.scrape as ReturnType<typeof vi.fn>).mockResolvedValue(doc);

    const acquisition = await collectDocuments(runFixture("scrape"), ports, new AbortController().signal);
    expect(acquisition.documents).toHaveLength(1);
    if (acquisition.documents[0].kind === "page") {
      expect(acquisition.documents[0].page.finalUrl).toBe("https://example.com/doc");
    }
    expect(acquisition.failures).toEqual([]);
  });

  it("returns documents from batch_scrape job pages", async () => {
    const ports = workerPortsFixture();
    const doc1 = makeDoc({ finalUrl: "https://example.com/doc1" });
    const doc2 = makeDoc({ finalUrl: "https://example.com/doc2" });

    const page1: FirecrawlJobPage = {
      status: "scraping",
      total: 2,
      completed: 1,
      documents: [doc1],
      failures: [],
      nextCursor: "cursor-1",
    };
    const page2: FirecrawlJobPage = {
      status: "completed",
      total: 2,
      completed: 2,
      documents: [doc2],
      failures: [],
      nextCursor: null,
    };

    (ports.firecrawl.startBatch as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "batch-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2);

    const acquisition = await collectDocuments(runFixture("batch_scrape"), ports, new AbortController().signal);
    expect(acquisition.documents).toHaveLength(2);
    expect(ports.firecrawl.getJobPage).toHaveBeenCalledTimes(2);
  });

  it("waits for an asynchronous crawl before following its pagination URL", async () => {
    const ports = workerPortsFixture();
    const doc = makeDoc();
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "crawl-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        status: "scraping",
        total: 0,
        completed: 0,
        documents: [],
        failures: [],
        nextCursor: "http://firecrawl-api:3002/v2/crawl/crawl-1?skip=0",
      })
      .mockResolvedValueOnce({
        status: "scraping",
        total: 1,
        completed: 1,
        documents: [doc],
        failures: [],
        nextCursor: "http://firecrawl-api:3002/v2/crawl/crawl-1?skip=1",
      });

    const acquisition = await collectDocuments(runFixture("crawl"), ports, new AbortController().signal);
    expect(acquisition.documents).toHaveLength(1);
    expect(ports.firecrawl.getJobPage).toHaveBeenNthCalledWith(1, "crawl", "crawl-1", null, expect.any(AbortSignal));
    expect(ports.firecrawl.getJobPage).toHaveBeenNthCalledWith(2, "crawl", "crawl-1", null, expect.any(AbortSignal));
  });

  it("collects failures from job pages", async () => {
    const ports = workerPortsFixture();
    const doc = makeDoc();
    (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "crawl-1" });
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        status: "scraping",
        total: 2,
        completed: 1,
        documents: [doc],
        failures: [{ url: "https://example.com/dead", code: "BLOCKLIST_URL", retryable: false }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        status: "completed",
        total: 2,
        completed: 2,
        documents: [],
        failures: [{ url: "https://example.com/timeout", code: "PLAYWRIGHT_TIMEOUT", retryable: true }],
        nextCursor: null,
      });

    await expect(collectDocuments(runFixture("crawl"), ports, new AbortController().signal))
      .rejects.toThrow(expect.objectContaining({
        code: "PLAYWRIGHT_UNAVAILABLE",
        retryable: true,
      }));
  });
});
