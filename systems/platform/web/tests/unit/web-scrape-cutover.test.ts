import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  prepareFirecrawlCutover,
  statusFirecrawlCutover,
  type FirecrawlCutoverStore,
} from "@/lib/web-scraping/cutover";

function fakeStore(overrides?: Partial<FirecrawlCutoverStore>): FirecrawlCutoverStore {
  return {
    latestWorkerHeartbeat: vi.fn().mockResolvedValue(null),
    listActiveRuns: vi.fn().mockResolvedValue([]),
    requeueForCutover: vi.fn().mockResolvedValue(0),
    countCandidates: vi.fn().mockResolvedValue(0),
    countServingMappings: vi.fn().mockResolvedValue(0),
    ...overrides,
  };
}

const NOW = "2026-07-28T12:00:00.000Z";

describe("prepareFirecrawlCutover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects preparation while a worker heartbeat is newer than 90 seconds", async () => {
    const store = fakeStore({
      latestWorkerHeartbeat: vi.fn().mockResolvedValue("2026-07-28T11:59:00.000Z"),
    });

    await expect(prepareFirecrawlCutover(store, NOW)).rejects.toThrow(
      /heartbeat/i,
    );
  });

  it("requeues active runs and returns a summary report", async () => {
    const runA = { id: "run-a", state: "claiming", firecrawlJobId: "fc-job-a" };
    const runB = { id: "run-b", state: "submitted", firecrawlJobId: "fc-job-b" };
    const store = fakeStore({
      latestWorkerHeartbeat: vi.fn().mockResolvedValue(null),
      listActiveRuns: vi.fn().mockResolvedValue([runA, runB]),
      requeueForCutover: vi.fn().mockResolvedValue(2),
      countCandidates: vi.fn().mockResolvedValue(42),
      countServingMappings: vi.fn().mockResolvedValue(3),
    });

    const report = await prepareFirecrawlCutover(store, NOW);

    expect(store.listActiveRuns).toHaveBeenCalled();
    expect(store.requeueForCutover).toHaveBeenCalledWith({
      runIds: ["run-a", "run-b"],
      availableAt: NOW,
      failureCode: "FIRECRAWL_CUTOVER_RETRY",
      clearFirecrawlJobId: true,
    });
    expect(report).toEqual({
      activeRunIds: ["run-a", "run-b"],
      requeued: 2,
      candidatesDeleted: 0,
      servingMappingsChanged: 0,
    });
  });

  it("aborts if candidate count decreases after requeue", async () => {
    const runA = { id: "run-a", state: "processing", firecrawlJobId: "fc-job-a" };
    const countCandidates = vi
      .fn()
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(40);
    const store = fakeStore({
      latestWorkerHeartbeat: vi.fn().mockResolvedValue(null),
      listActiveRuns: vi.fn().mockResolvedValue([runA]),
      requeueForCutover: vi.fn().mockResolvedValue(1),
      countCandidates,
    });

    await expect(prepareFirecrawlCutover(store, NOW)).rejects.toThrow(
      /decreased/,
    );
  });

  it("aborts if serving mapping count changes", async () => {
    const runA = { id: "run-a", state: "claiming", firecrawlJobId: null };
    const countServingMappings = vi
      .fn()
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(5);
    const store = fakeStore({
      latestWorkerHeartbeat: vi.fn().mockResolvedValue(null),
      listActiveRuns: vi.fn().mockResolvedValue([runA]),
      requeueForCutover: vi.fn().mockResolvedValue(1),
      countServingMappings,
    });

    await expect(prepareFirecrawlCutover(store, NOW)).rejects.toThrow(
      /mapping.*changed/,
    );
  });
});

describe("statusFirecrawlCutover", () => {
  it("returns current state without mutation", async () => {
    const runA = { id: "run-a", state: "claiming", firecrawlJobId: "fc-job-a" };
    const store = fakeStore({
      latestWorkerHeartbeat: vi.fn().mockResolvedValue("2026-07-28T11:50:00.000Z"),
      listActiveRuns: vi.fn().mockResolvedValue([runA]),
    });

    const status = await statusFirecrawlCutover(store);

    expect(status).toEqual({
      heartbeat: "2026-07-28T11:50:00.000Z",
      activeRunCount: 1,
      candidatesDeleted: 0,
      servingMappingsChanged: 0,
    });

    expect(store.requeueForCutover).not.toHaveBeenCalled();
  });
});
