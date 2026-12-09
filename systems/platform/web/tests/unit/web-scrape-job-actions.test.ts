import { describe, expect, it } from "vitest";
import { allowedActionsForJob, selectRetryTargets } from "@/lib/web-scraping/job-state";
import type {
  ScrapeJobAction,
  ScrapeJobState,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";

const uuid = "00000000-0000-4000-8000-000000000001";

function result(overrides: Partial<ScrapeResultSummary>): ScrapeResultSummary {
  return {
    id: uuid,
    kind: "content",
    state: "failed",
    canonicalUrl: "https://example.go.id/berita",
    finalUrl: null,
    title: null,
    description: null,
    mediaType: null,
    byteSize: null,
    normalizedChecksum: null,
    availableArtifacts: [],
    retryable: true,
    failure: null,
    knowledgeItem: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("allowedActionsForJob", () => {
  const expectations: Array<[ScrapeJobState, ScrapeJobAction[]]> = [
    ["queued", ["cancel"]],
    ["scraping", ["cancel"]],
    ["retrying", ["cancel"]],
    ["needs_review", ["review", "fail"]],
    ["failed", ["retry", "delete"]],
    ["cancelled", ["retry", "delete"]],
    ["indexing", []],
    ["purging", []],
    ["completed", ["open_knowledge_items"]],
  ];

  for (const [state, actions] of expectations) {
    it(`exposes ${actions.length ? actions.join(" and ") : "no"} action(s) from ${state}`, () => {
      expect(allowedActionsForJob(state)).toEqual(actions);
    });
  }

  it("returns a frozen list from job state", () => {
    expect(Object.isFrozen(allowedActionsForJob("queued"))).toBe(true);
    expect(Object.isFrozen(allowedActionsForJob("completed"))).toBe(true);
    expect(Object.isFrozen(allowedActionsForJob("indexing"))).toBe(true);
  });
});

describe("selectRetryTargets", () => {
  it("targets failed content results and discovered URLs", () => {
    const failed = result({ state: "failed", canonicalUrl: "https://example.go.id/a" });
    const discovered = result({
      kind: "discovery",
      state: "discovered",
      canonicalUrl: "https://example.go.id/c",
    });
    const targeted = selectRetryTargets([failed, discovered]);
    expect(targeted).toContain(failed);
    expect(targeted).toContain(discovered);
  });

  it("excludes already indexed results", () => {
    const indexed = result({
      state: "indexed",
      canonicalUrl: "https://example.go.id/b",
      normalizedChecksum: "sha256:abc",
      knowledgeItem: { sourceId: uuid, title: "B", href: "/k/b", publicationState: "published" },
    });
    expect(selectRetryTargets([indexed])).toEqual([]);
  });

  it("never reopens a terminal rejected result for the same canonicalUrl and checksum", () => {
    const rejected = result({
      state: "rejected",
      canonicalUrl: "https://example.go.id/d",
      normalizedChecksum: "sha256:def",
    });
    expect(selectRetryTargets([rejected])).toEqual([]);
    const changedChecksum = result({
      state: "failed",
      canonicalUrl: "https://example.go.id/d",
      normalizedChecksum: "sha256:changed",
    });
    expect(selectRetryTargets([changedChecksum])).toContain(changedChecksum);
  });

  it("excludes reviewable, processing, and retrying results", () => {
    const needsReview = result({ state: "needs_review" });
    const processing = result({ state: "processing" });
    const retrying = result({ state: "retrying" });
    expect(selectRetryTargets([needsReview, processing, retrying])).toEqual([]);
  });

  it("returns an empty list for an empty result set", () => {
    expect(selectRetryTargets([])).toEqual([]);
  });
});
