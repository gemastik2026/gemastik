import { describe, expect, it, vi } from "vitest";
import { ScrapingWorker } from "@/worker/scraping-worker";
import type { WebScrapeRepository } from "@/lib/web-scraping/repository";
import type { ClaimedScrapeAttempt } from "@/lib/web-scraping/worker-types";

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

function attemptFixture(overrides: Partial<ClaimedScrapeAttempt> = {}): ClaimedScrapeAttempt {
  return {
    jobId: "job-1",
    attemptId: "attempt-1",
    attempt: 1,
    institutionId: "inst-1",
    operation: "scrape",
    sourceUrl: "https://example.go.id/beranda",
    requestOptions: {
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
    firecrawlJobId: null,
    cancelRequestedAt: null,
    leaseOwner: "worker-1",
    maxAutomaticRetries: 2,
    ...overrides,
  };
}

describe("ScrapingWorker", () => {
  it("records a heartbeat before claiming scrape attempt work", async () => {
    const heartbeats: string[] = [];
    const repository = {
      recordHeartbeat: vi.fn(async (workerId: string) => {
        heartbeats.push(workerId);
      }),
      claimBulkOperation: vi.fn(() => {
        worker.stop();
        return null;
      }),
      getBulkItems: vi.fn(),
    } as unknown as WebScrapeRepository;
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
      sleep: vi.fn(async () => worker.stop()),
      claimAttempt: vi.fn().mockResolvedValue(null),
    });

    await worker.run();

    expect(heartbeats).toEqual([worker.workerId]);
  });

  it("does not claim an attempt while Firecrawl is unhealthy", async () => {
    const repository = repositoryFixture();
    const claimAttempt = vi.fn();
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "unhealthy" }),
      sleep: vi.fn(async () => worker.stop()),
      claimAttempt,
    });
    await worker.run();
    expect(claimAttempt).not.toHaveBeenCalled();
  });

  it("claims the next attempt and processes it through the acquisition ports", async () => {
    const repository = repositoryFixture();
    const claimed = attemptFixture();
    const processAttempt = vi.fn().mockResolvedValue(undefined);
    const claimAttempt = vi.fn()
      .mockResolvedValueOnce(claimed)
      .mockResolvedValueOnce(null);
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
      sleep: vi.fn(async () => worker.stop()),
      claimAttempt,
      processAttempt,
    });

    await worker.run();

    expect(claimAttempt).toHaveBeenCalledWith({
      workerId: worker.workerId,
      leaseSeconds: expect.any(Number),
    });
    expect(processAttempt).toHaveBeenCalledTimes(1);
    expect(processAttempt).toHaveBeenCalledWith(
      claimed,
      expect.any(Object),
      expect.any(AbortSignal),
    );
  });

  it("continues polling when no attempt is available", async () => {
    const repository = repositoryFixture();
    const claimAttempt = vi.fn().mockResolvedValue(null);
    let worker!: ScrapingWorker;
    worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
      sleep: vi.fn(async () => worker.stop()),
      claimAttempt,
    });

    await worker.run();

    expect(claimAttempt).toHaveBeenCalled();
  });
});
