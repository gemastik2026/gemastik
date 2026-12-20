import { describe, expect, it } from "vitest";
import {
  JOB_TRANSITIONS,
  RESULT_TRANSITIONS,
  deriveJobState,
  derivePurgeEligibility,
} from "@/lib/web-scraping/job-state";
import type { ScrapeJobState, ScrapeResultState } from "@/lib/web-scraping/job-types";

const jobStates: ScrapeJobState[] = [
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
];

const resultStates: ScrapeResultState[] = [
  "discovered",
  "processing",
  "needs_review",
  "failed",
  "retrying",
  "indexing",
  "indexed",
  "rejected",
];

const EXPECTED_JOB_TRANSITIONS: Record<ScrapeJobState, readonly ScrapeJobState[]> = {
  queued: ["scraping", "cancelled"],
  scraping: ["needs_review", "failed", "cancelled", "purging"],
  needs_review: ["indexing", "failed"],
  failed: ["retrying"],
  cancelled: ["retrying"],
  retrying: ["scraping", "cancelled"],
  indexing: ["needs_review", "failed", "purging"],
  purging: ["completed"],
  completed: [],
};

const EXPECTED_RESULT_TRANSITIONS: Record<ScrapeResultState, readonly ScrapeResultState[]> = {
  discovered: ["processing"],
  processing: ["needs_review", "failed"],
  needs_review: ["indexing", "rejected", "failed"],
  failed: ["retrying"],
  retrying: ["processing", "failed"],
  indexing: ["indexed", "failed"],
  indexed: [],
  rejected: [],
};

describe("transition matrices", () => {
  it("declares the exhaustive job transition matrix (allowed and forbidden)", () => {
    expect(JOB_TRANSITIONS).toEqual(EXPECTED_JOB_TRANSITIONS);
    for (const from of jobStates) {
      expect(JOB_TRANSITIONS[from].every((to) => jobStates.includes(to))).toBe(true);
      expect(JOB_TRANSITIONS[from]).not.toContain(from);
    }
  });

  it("declares the exhaustive result transition matrix (allowed and forbidden)", () => {
    expect(RESULT_TRANSITIONS).toEqual(EXPECTED_RESULT_TRANSITIONS);
    for (const from of resultStates) {
      expect(RESULT_TRANSITIONS[from].every((to) => resultStates.includes(to))).toBe(true);
      expect(RESULT_TRANSITIONS[from]).not.toContain(from);
    }
  });

  it("covers every source state in both matrices", () => {
    expect(Object.keys(JOB_TRANSITIONS).sort()).toEqual([...jobStates].sort());
    expect(Object.keys(RESULT_TRANSITIONS).sort()).toEqual([...resultStates].sort());
  });

  it("keeps discovered -> processing the only content acquisition transition", () => {
    expect(RESULT_TRANSITIONS.discovered).toEqual(["processing"]);
    expect(RESULT_TRANSITIONS.indexed).toEqual([]);
    expect(RESULT_TRANSITIONS.rejected).toEqual([]);
  });
});

describe("deriveJobState", () => {
  it("prioritizes reviewable results over indexing results", () => {
    expect(deriveJobState([{ kind: "content", state: "needs_review" }])).toBe("needs_review");
    expect(
      deriveJobState([
        { kind: "content", state: "indexing" },
        { kind: "content", state: "needs_review" },
      ]),
    ).toBe("needs_review");
  });

  it("treats every-content-rejected as failed", () => {
    expect(deriveJobState([{ kind: "content", state: "rejected" }])).toBe("failed");
  });

  it("derives purging from indexed content and durable discoveries", () => {
    expect(
      deriveJobState([
        { kind: "content", state: "indexed" },
        { kind: "content", state: "rejected" },
      ]),
    ).toBe("purging");
    expect(deriveJobState([{ kind: "content", state: "indexed" }])).toBe("purging");
    expect(deriveJobState([{ kind: "discovery", state: "discovered" }])).toBe("purging");
  });

  it("derives failed when every content result failed", () => {
    expect(deriveJobState([{ kind: "content", state: "failed" }])).toBe("failed");
  });

  it("derives queued from an empty result set and leaves purge gating to the caller", () => {
    expect(deriveJobState([])).toBe("queued");
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: [],
      }).eligible,
    ).toBe(true);
  });
});

describe("derivePurgeEligibility", () => {
  it("requires a completed acquisition before any purge", () => {
    expect(
      derivePurgeEligibility({
        operation: "scrape",
        acquisitionComplete: false,
        resultStates: ["indexed"],
      }).eligible,
    ).toBe(false);
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: false,
        resultStates: ["discovered"],
      }).eligible,
    ).toBe(false);
  });

  it("requires one indexed content result for scrape/crawl with all others terminal", () => {
    expect(
      derivePurgeEligibility({
        operation: "crawl",
        acquisitionComplete: true,
        resultStates: ["rejected"],
      }).eligible,
    ).toBe(false);
    expect(
      derivePurgeEligibility({
        operation: "scrape",
        acquisitionComplete: true,
        resultStates: ["indexed"],
      }).eligible,
    ).toBe(true);
    expect(
      derivePurgeEligibility({
        operation: "crawl",
        acquisitionComplete: true,
        resultStates: ["indexed", "rejected"],
      }).eligible,
    ).toBe(true);
    expect(
      derivePurgeEligibility({
        operation: "crawl",
        acquisitionComplete: true,
        resultStates: ["indexed", "indexing"],
      }).eligible,
    ).toBe(false);
    expect(
      derivePurgeEligibility({
        operation: "scrape",
        acquisitionComplete: true,
        resultStates: [],
      }).eligible,
    ).toBe(false);
  });

  it("permits a completed map with zero or more durable discoveries", () => {
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: [],
      }).eligible,
    ).toBe(true);
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: ["discovered"],
      }).eligible,
    ).toBe(true);
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: ["discovered", "discovered"],
      }).eligible,
    ).toBe(true);
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: ["rejected"],
      }).eligible,
    ).toBe(false);
  });

  it("explains ineligibility with a reason and nulls it when eligible", () => {
    const denied = derivePurgeEligibility({
      operation: "crawl",
      acquisitionComplete: true,
      resultStates: ["rejected"],
    });
    expect(denied.eligible).toBe(false);
    expect(denied.reason).toEqual(expect.any(String) as unknown);
    expect(
      derivePurgeEligibility({
        operation: "map",
        acquisitionComplete: true,
        resultStates: ["discovered"],
      }).reason,
    ).toBeNull();
  });
});
