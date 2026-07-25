import { describe, expect, it, vi } from "vitest";
import { ScrapingWorker } from "@/worker/scraping-worker";
import type { WebScrapeRepository } from "@/lib/web-scraping/repository";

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
    } as unknown as WebScrapeRepository;
    const worker = new ScrapingWorker(repository);

    await worker.run();

    expect(heartbeats).toEqual([worker.workerId]);
  });
});
