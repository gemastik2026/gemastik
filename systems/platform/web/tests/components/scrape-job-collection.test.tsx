import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ScrapeJobCollection,
  type ScrapeJobCollectionQuery,
} from "@/components/web-scraping/scrape-job-collection";
import type {
  CursorPage,
  ScrapeJobCounts,
  ScrapeJobState,
  ScrapeJobSummary,
} from "@/lib/web-scraping/job-types";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/workspace/acme/knowledge/web-scraping",
}));

const ZERO_COUNTS: ScrapeJobCounts = {
  discovered: 0,
  acquired: 0,
  failed: 0,
  needsReview: 0,
  indexing: 0,
  indexed: 0,
  rejected: 0,
};

const acmeOwner = {
  ownerScope: "institution" as const,
  institutionId: "20000000-0000-4000-8000-000000000001",
  institutionSlug: "acme",
  institutionName: "Acme",
  institutionStatus: "active" as const,
};

const platformOwner = {
  ownerScope: "platform" as const,
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};

function makeJob(overrides: Partial<ScrapeJobSummary> = {}): ScrapeJobSummary {
  return {
    id: "job-1",
    operation: "scrape",
    sourceUrl: "https://example.go.id/informasi",
    state: "completed",
    counts: { ...ZERO_COUNTS, indexed: 3, needsReview: 1 },
    attemptCount: 2,
    allowedActions: ["open_knowledge_items"],
    failure: null,
    optionsPurgedAt: "2026-08-01T00:05:00Z",
    owner: acmeOwner,
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:10:00Z",
    ...overrides,
  };
}

function stateCounts(
  overrides: Partial<Record<ScrapeJobState, number>> = {},
): Record<ScrapeJobState, number> {
  return {
    queued: 0,
    scraping: 0,
    needs_review: 0,
    failed: 0,
    cancelled: 0,
    retrying: 0,
    indexing: 0,
    purging: 0,
    completed: 0,
    ...overrides,
  };
}

function samplePage(): CursorPage<ScrapeJobSummary> {
  return {
    items: [
      makeJob(),
      makeJob({
        id: "job-2",
        operation: "crawl",
        sourceUrl: "https://kominfo.go.id/berita",
        state: "failed",
        attemptCount: 3,
        counts: { ...ZERO_COUNTS, failed: 2 },
        allowedActions: ["retry", "delete"],
        failure: { code: "WEB_SCRAPE_FETCH_FAILED", summary: "Upstream fetch failed." },
      }),
    ],
    nextCursor: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
});

describe("ScrapeJobCollection", () => {
  it("renders Platform owner labels and the owner filter on a platform collection", () => {
    render(
      <ScrapeJobCollection
        routeContext={{
          portal: "platform",
          basePath: "/platform/knowledge",
          apiBasePath: "/api/platform/knowledge",
        }}
        page={{
          items: [makeJob({ owner: platformOwner }), makeJob({ id: "job-2", owner: acmeOwner })],
          nextCursor: null,
        }}
        counts={stateCounts({ completed: 2 })}
        ownerFilter="20000000-0000-4000-8000-000000000001"
        ownerOptions={[{ value: "20000000-0000-4000-8000-000000000001", label: "Acme · Aktif" }]}
      />,
    );

    const filter = screen.getByRole("combobox", { name: "Pemilik" });
    expect(filter.closest("[class*='-container']")?.textContent).toContain("Acme");
    expect(document.querySelector<HTMLInputElement>('input[name="owner"]')).toHaveValue(
      "20000000-0000-4000-8000-000000000001",
    );
    expect(screen.getAllByText("Platform").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Acme · Aktif").length).toBeGreaterThan(0);
  });

  it("omits the owner filter and owner column for a workspace collection", () => {
    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{ items: [makeJob()], nextCursor: null }}
        counts={stateCounts({ completed: 1 })}
      />,
    );

    expect(screen.queryByLabelText("Pemilik")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Pemilik" })).not.toBeInTheDocument();
  });

  it("renders operation/state/search filters and accessible desktop table plus mobile cards", () => {
    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={samplePage()}
        counts={stateCounts({ completed: 1, failed: 1 })}
      />,
    );

    expect(screen.getByRole("search")).toBeInTheDocument();
    expect(screen.getByLabelText("Cari pekerjaan")).toBeInTheDocument();
    expect(screen.getByLabelText("Operation")).toBeInTheDocument();
    expect(screen.getByLabelText("State")).toBeInTheDocument();

    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getAllByText("example.go.id/informasi").length).toBeGreaterThan(0);
    expect(screen.getAllByText("kominfo.go.id/berita").length).toBeGreaterThan(0);

    expect(screen.getAllByText("1 needs review · 3 indexed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("2 failed").length).toBeGreaterThan(0);

    const detailLinks = screen.getAllByRole("link", { name: "Detail" });
    expect(detailLinks[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/web-scraping/jobs/job-1",
    );
    expect(detailLinks[1]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/web-scraping/jobs/job-2",
    );
  });

  it("shows state-count chips that link to filtered views and prefills filters from the query", () => {
    const query: ScrapeJobCollectionQuery = {
      operation: "crawl",
      state: null,
      search: "kominfo",
      cursor: null,
    };
    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{ items: [makeJob()], nextCursor: "cursor-next" }}
        counts={stateCounts({ failed: 2, needs_review: 1 })}
        query={query}
      />,
    );

    const failedChip = screen.getByRole("link", { name: "Failed 2" });
    expect(failedChip).toHaveAttribute("href", expect.stringContaining("state=failed"));
    const reviewChip = screen.getByRole("link", { name: "Needs review 1" });
    expect(reviewChip).toHaveAttribute("href", expect.stringContaining("state=needs_review"));

    expect(
      screen.getByLabelText("Operation").closest("[class*='-container']")?.textContent,
    ).toContain("Crawl");
    expect(document.querySelector<HTMLInputElement>('input[name="operation"]')).toHaveValue(
      "crawl",
    );
    expect(screen.getByLabelText("State").closest("[class*='-container']")?.textContent).toContain(
      "All states",
    );
    expect(document.querySelector<HTMLInputElement>('input[name="state"]')).toHaveValue("");
    expect(screen.getByLabelText("Cari pekerjaan")).toHaveValue("kominfo");
  });

  it("renders pagination links that preserve the current filters", () => {
    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{ items: [makeJob()], nextCursor: "abc123" }}
        counts={stateCounts()}
        query={{ operation: "scrape", state: null, search: "layanan", cursor: null }}
      />,
    );

    const next = screen.getByRole("button", { name: /Halaman berikutnya/ });
    expect(next).toHaveAttribute("href", expect.stringContaining("cursor=abc123"));
    expect(next).toHaveAttribute("href", expect.stringContaining("operation=scrape"));
    expect(next).toHaveAttribute("href", expect.stringContaining("search=layanan"));
  });

  it("polls the collection once per interval while at least one item is active", async () => {
    vi.useFakeTimers();
    const fetchCollection = vi.fn().mockResolvedValue({
      items: [
        makeJob({ state: "scraping", allowedActions: ["cancel"] }),
        makeJob({ id: "job-2", state: "queued", allowedActions: ["cancel"] }),
      ],
      nextCursor: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve(
          new Response(JSON.stringify(await fetchCollection()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );

    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{
          items: [
            makeJob({ state: "scraping", allowedActions: ["cancel"] }),
            makeJob({ id: "job-2", state: "queued", allowedActions: ["cancel"] }),
          ],
          nextCursor: null,
        }}
        counts={stateCounts()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(1);
    const firstCall = vi.mocked(globalThis.fetch).mock.calls[0];
    const url: unknown = firstCall?.[0];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(3);
  });

  it("pauses polling while the document is hidden", async () => {
    vi.useFakeTimers();
    const fetchCollection = vi.fn().mockResolvedValue({
      items: [makeJob({ state: "scraping", allowedActions: ["cancel"] })],
      nextCursor: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve(
          new Response(JSON.stringify(await fetchCollection()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );

    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{
          items: [makeJob({ state: "scraping", allowedActions: ["cancel"] })],
          nextCursor: null,
        }}
        counts={stateCounts()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchCollection.mock.calls.length).toBeGreaterThan(1);
  });

  it("does not poll when no page item is active", async () => {
    vi.useFakeTimers();
    const fetchCollection = vi.fn();
    vi.stubGlobal("fetch", fetchCollection);

    render(
      <ScrapeJobCollection
        institutionSlug="acme"
        page={{ items: [makeJob({ state: "completed" })], nextCursor: null }}
        counts={stateCounts()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(fetchCollection).not.toHaveBeenCalled();
  });

  it("drops stale polling data and starts a fresh poll after page navigation", async () => {
    vi.useFakeTimers();
    const oldPage = {
      items: [makeJob({ id: "job-old", state: "scraping", allowedActions: ["cancel"] })],
      nextCursor: null,
    };
    const newPage = {
      items: [makeJob({ id: "job-new", state: "scraping", allowedActions: ["cancel"] })],
      nextCursor: null,
    };
    const stalePolled = {
      items: [makeJob({ id: "job-old", state: "completed" })],
      nextCursor: null,
    };
    const freshPolled = {
      items: [makeJob({ id: "job-new", state: "completed" })],
      nextCursor: null,
    };
    let resolveOld: ((value: unknown) => void) | undefined;
    let resolveNew: ((value: unknown) => void) | undefined;
    let call = 0;
    const fetchCollection = vi.fn(() => {
      const currentCall = call;
      call += 1;
      return new Promise((resolve) => {
        if (currentCall === 0) resolveOld = resolve;
        else resolveNew = resolve;
      });
    });
    vi.stubGlobal("fetch", fetchCollection);
    const { rerender } = render(
      <ScrapeJobCollection institutionSlug="acme" page={oldPage} counts={stateCounts()} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(1);
    rerender(<ScrapeJobCollection institutionSlug="acme" page={newPage} counts={stateCounts()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchCollection).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("example.go.id/informasi").length).toBeGreaterThan(0);
    await act(async () => {
      resolveOld?.({ ok: true, json: () => Promise.resolve(stalePolled) });
      await Promise.resolve();
    });
    expect(within(screen.getByRole("table")).queryByText("Completed")).not.toBeInTheDocument();
    await act(async () => {
      resolveNew?.({ ok: true, json: () => Promise.resolve(freshPolled) });
      await Promise.resolve();
    });
    expect(within(screen.getByRole("table")).getAllByText("Completed").length).toBeGreaterThan(0);
  });
});
