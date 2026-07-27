import { describe, expect, it, vi } from "vitest";
import { ScrapingWorker } from "@/worker/scraping-worker";
import type { WebScrapeRepository } from "@/lib/web-scraping/repository";
import type { ClaimedScrapeRun } from "@/lib/web-scraping/worker-types";
import { ScrapeDependencyError } from "@/lib/web-scraping/worker-types";

function repositoryFixture(overrides: Partial<WebScrapeRepository> = {}): WebScrapeRepository {
  return {
    recordHeartbeat: vi.fn(),
    claimBulkOperation: vi.fn().mockResolvedValue(null),
    claimRun: vi.fn(),
    deferRun: vi.fn(),
    failRun: vi.fn(),
    getBulkItems: vi.fn(),
    createConfig: vi.fn(),
    enqueueRun: vi.fn(),
    cancelRun: vi.fn(),
    updateConfigState: vi.fn(),
    createBulkOperation: vi.fn(),
    claimDueConfigs: vi.fn(),
    renewLease: vi.fn(),
    transitionRevision: vi.fn(),
    updateBulkItemState: vi.fn(),
    updateBulkProgress: vi.fn(),
    ...overrides,
  };
}

function runFixture(overrides: Partial<ClaimedScrapeRun> = {}): ClaimedScrapeRun {
  return {
    id: "run-1",
    institutionId: "inst-1",
    configId: "cfg-1",
    targetAgentId: "agent-1",
    operation: "scrape",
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

describe("ScrapingWorker", () => {
  it("records a heartbeat before waiting for scrape work", async () => {
    const heartbeats: string[] = [];
    const repository = {
      recordHeartbeat: vi.fn(async (workerId: string) => {
        heartbeats.push(workerId);
      }),
      claimBulkOperation: vi.fn(() => {
        worker.stop();
        return null;
      }),
      claimRun: vi.fn(),
      deferRun: vi.fn(),
      failRun: vi.fn(),
      getBulkItems: vi.fn(),
      createConfig: vi.fn(),
      enqueueRun: vi.fn(),
      cancelRun: vi.fn(),
      updateConfigState: vi.fn(),
      createBulkOperation: vi.fn(),
      claimDueConfigs: vi.fn(),
      renewLease: vi.fn(),
      transitionRevision: vi.fn(),
      updateBulkItemState: vi.fn(),
      updateBulkProgress: vi.fn(),
    } as unknown as WebScrapeRepository;
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
      sleep: vi.fn(async () => worker.stop()),
    });

    await worker.run();

    expect(heartbeats).toEqual([worker.workerId]);
  });

  it("does not claim a run while Firecrawl is unhealthy", async () => {
    const repository = repositoryFixture();
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "unhealthy" }),
      sleep: vi.fn(async () => worker.stop()),
    });
    await worker.run();
    expect(repository.claimRun).not.toHaveBeenCalled();
  });

  it("defers retryable failures and clears a missing remote job id", async () => {
    const repository = repositoryFixture({
      claimRun: vi.fn()
        .mockResolvedValueOnce(runFixture({ attempt: 2, maxAttempts: 5, firecrawlJobId: "gone" }))
        .mockResolvedValueOnce(null),
    });
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
      sleep: vi.fn(async () => worker.stop()),
      processRun: vi.fn().mockRejectedValue(new ScrapeDependencyError(
        "FIRECRAWL_JOB_MISSING",
        "firecrawl",
        true,
      )),
    });
    await worker.run();
    expect(repository.deferRun).toHaveBeenCalledWith(expect.objectContaining({
      code: "FIRECRAWL_JOB_MISSING",
      delaySeconds: 10,
      clearFirecrawlJobId: true,
    }));
  });
});
