import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaygroundResponse } from "@/components/web-scraping/playground-response";
import type {
  ScrapeJobCounts,
  ScrapeJobDetailView,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";

const ZERO_COUNTS: ScrapeJobCounts = {
  discovered: 0,
  acquired: 0,
  failed: 0,
  needsReview: 0,
  indexing: 0,
  indexed: 0,
  rejected: 0,
};

function makeResult(overrides: Partial<ScrapeResultSummary> = {}): ScrapeResultSummary {
  return {
    id: "result-1",
    kind: "content",
    state: "needs_review",
    canonicalUrl: "https://example.go.id/informasi",
    finalUrl: null,
    title: "Hasil satu",
    description: "Deskripsi halaman",
    mediaType: "text/html",
    byteSize: 1234,
    normalizedChecksum: null,
    availableArtifacts: [],
    retryable: false,
    failure: null,
    knowledgeItem: null,
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<ScrapeJobDetailView> = {}): ScrapeJobDetailView {
  return {
    id: "job-1",
    operation: "scrape",
    sourceUrl: "https://example.go.id/informasi",
    state: "needs_review",
    counts: ZERO_COUNTS,
    attemptCount: 1,
    allowedActions: ["review", "fail"],
    failure: null,
    optionsPurgedAt: null,
    owner: {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    },
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    attempts: [],
    results: { items: [], nextCursor: null },
    knowledgeLinks: [],
    reviewedAt: null,
    terminalAt: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PlaygroundResponse", () => {
  it("renders authenticated artifact screenshots directly without the image optimizer", () => {
    const result = makeResult({ availableArtifacts: ["screenshot"] });
    render(
      <PlaygroundResponse
        state={{
          kind: "job",
          job: makeJob({ results: { items: [result], nextCursor: null } }),
          selectedResultId: null,
        }}
        institutionSlug="ppid"
        apiBasePath="/api/workspaces/ppid/scrape-jobs"
      />,
    );

    const image = screen.getByRole("img", { name: "Stored result screenshot" });
    expect(image).toHaveAttribute(
      "src",
      "/api/workspaces/ppid/scrape-jobs/job-1/artifacts/result-1/screenshot",
    );
    expect(image.getAttribute("src")).not.toContain("/_next/image");
    expect(image).not.toHaveAttribute("srcset");
  });

  it("ignores a late artifact response after switching results", async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    let resolveSecond: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/result-1/preview")) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveSecond = resolve;
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = makeResult({
      id: "result-1",
      title: "Hasil satu",
      availableArtifacts: ["preview"],
    });
    const second = makeResult({
      id: "result-2",
      title: "Hasil dua",
      availableArtifacts: ["preview"],
    });
    render(
      <PlaygroundResponse
        state={{
          kind: "job",
          job: makeJob({ results: { items: [first, second], nextCursor: null } }),
          selectedResultId: null,
        }}
        institutionSlug="ppid"
        apiBasePath="/api/workspaces/ppid/scrape-jobs"
      />,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Hasil dua/ }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "/api/workspaces/ppid/scrape-jobs/job-1/artifacts/result-2/preview",
    );
    await act(async () => {
      resolveFirst?.({
        ok: true,
        status: 200,
        text: () => Promise.resolve("Isi pertama"),
      });
      resolveSecond?.({
        ok: true,
        status: 200,
        text: () => Promise.resolve("Isi kedua"),
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(await screen.findByText("Isi kedua")).toBeInTheDocument();
    expect(screen.queryByText("Isi pertama")).not.toBeInTheDocument();
  });
});
