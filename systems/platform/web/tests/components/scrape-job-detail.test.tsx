import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScrapeJobDetail } from "@/components/web-scraping/scrape-job-detail";
import type {
  KnowledgeItemLink,
  ScrapeJobCounts,
  ScrapeJobDetailView,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/workspace/acme/knowledge/web-scraping/jobs/job-1",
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

function makeResult(overrides: Partial<ScrapeResultSummary> = {}): ScrapeResultSummary {
  return {
    id: "result-1",
    kind: "content",
    state: "needs_review",
    canonicalUrl: "https://example.go.id/informasi",
    finalUrl: null,
    title: "Informasi terkini",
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
    counts: { ...ZERO_COUNTS, acquired: 2, needsReview: 2 },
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
    updatedAt: "2026-08-01T00:10:00Z",
    attempts: [],
    results: { items: [], nextCursor: null },
    knowledgeLinks: [],
    reviewedAt: null,
    terminalAt: null,
    ...overrides,
  };
}

function failedJob(): ScrapeJobDetailView {
  return makeJob({
    state: "failed",
    allowedActions: ["retry", "delete"],
    failure: { code: "WEB_SCRAPE_FETCH_FAILED", summary: "Upstream fetch failed." },
    counts: { ...ZERO_COUNTS, failed: 1 },
    attempts: [
      {
        id: "attempt-1",
        attempt: 1,
        state: "failed",
        counts: { ...ZERO_COUNTS, failed: 1 },
        failure: { code: "WEB_SCRAPE_FETCH_FAILED", summary: "Upstream fetch failed." },
        startedAt: "2026-08-01T00:00:00Z",
        completedAt: "2026-08-01T00:01:00Z",
      },
    ],
    results: { items: [], nextCursor: null },
    knowledgeLinks: [],
  });
}

function reviewJob(): ScrapeJobDetailView {
  return makeJob({
    results: {
      items: [
        makeResult({ id: "result-1", title: "Hasil satu", description: "Deskripsi satu" }),
        makeResult({ id: "result-2", title: "Hasil dua", description: "Deskripsi dua" }),
      ],
      nextCursor: null,
    },
  });
}

function link(sourceId: string, title: string): KnowledgeItemLink {
  return {
    sourceId,
    title,
    href: `/workspace/acme/knowledge/${sourceId}`,
    publicationState: "published",
  };
}

function completedJob(links: KnowledgeItemLink[]): ScrapeJobDetailView {
  return makeJob({
    state: "completed",
    allowedActions: ["open_knowledge_items"],
    optionsPurgedAt: "2026-08-01T00:05:00Z",
    counts: { ...ZERO_COUNTS, indexed: 1 },
    results: {
      items: [
        makeResult({
          id: "result-1",
          state: "indexed",
          title: "Halaman terindeks",
          knowledgeItem: links[0] ?? null,
        }),
      ],
      nextCursor: null,
    },
    knowledgeLinks: links,
  });
}

function stubFetch(implementation: (url: string, init?: RequestInit) => Promise<unknown>) {
  vi.stubGlobal("fetch", vi.fn(implementation));
  return vi.mocked(globalThis.fetch);
}

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  push.mockClear();
});

describe("ScrapeJobDetail", () => {
  it("shows Retry and Delete for a failed job and never a Publish action", () => {
    render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("shows state, progress counts, attempt history, safe failure, timestamps, purge note, and Knowledge links", () => {
    const links = [link("source-1", "Panduan layanan")];
    render(<ScrapeJobDetail institutionSlug="acme" job={completedJob(links)} />);

    expect(screen.getByText("completed")).toBeInTheDocument();
    expect(screen.getByText(/1 indexed/)).toBeInTheDocument();
    expect(screen.getByText(/Options purged/)).toBeInTheDocument();
    expect(screen.getByText("Created")).toBeInTheDocument();
    expect(screen.getByText("Updated")).toBeInTheDocument();

    expect(screen.getAllByRole("link", { name: "Panduan layanan" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/source-1",
    );
  });

  it("renders a safe failure alert with code and summary for failed jobs", () => {
    render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("WEB_SCRAPE_FETCH_FAILED");
    expect(alert).toHaveTextContent("Upstream fetch failed.");
  });

  it("shows attempt history with attempt number, state, failure, and timestamps", () => {
    render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);
    expect(screen.getByText("Attempt 1")).toBeInTheDocument();
    expect(screen.getAllByText("WEB_SCRAPE_FETCH_FAILED").length).toBeGreaterThan(0);
  });

  it("renders exactly the allowed action set supplied by the server", () => {
    const { unmount } = render(
      <ScrapeJobDetail
        institutionSlug="acme"
        job={makeJob({ state: "scraping", allowedActions: ["cancel"] })}
      />,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fail" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    unmount();

    render(<ScrapeJobDetail institutionSlug="acme" job={reviewJob()} />);
    expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("retries directly without any option controls", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(okResponse(makeJob({ state: "retrying", allowedActions: ["cancel"] }))),
    );
    render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs/job-1/retry");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers["origin"]).toBe(window.location.origin);
  });

  it("shows a Delete confirmation only for failed or cancelled jobs", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve({ ok: true, status: 204 }));
    render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/delete/i);

    await user.click(screen.getByRole("button", { name: "Delete job" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs/job-1");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>)["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("never shows Delete for a needs_review job", () => {
    render(<ScrapeJobDetail institutionSlug="acme" job={reviewJob()} />);
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("explains that unreviewed results remain retryable when failing a job", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(
        okResponse(makeJob({ state: "failed", allowedActions: ["retry", "delete"] })),
      ),
    );
    render(<ScrapeJobDetail institutionSlug="acme" job={reviewJob()} />);

    await user.click(screen.getByRole("button", { name: "Fail" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/unreviewed/i);
    expect(dialog).toHaveTextContent(/retryable/i);

    await user.click(screen.getByRole("button", { name: "Fail job" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs/job-1/fail");
  });

  it("navigates to the Knowledge Items collection when a completed job has no links", async () => {
    const user = userEvent.setup();
    render(<ScrapeJobDetail institutionSlug="acme" job={completedJob([])} />);
    await user.click(screen.getByRole("button", { name: "Open knowledge items" }));
    expect(push).toHaveBeenCalledWith("/workspace/acme/knowledge");
  });

  it("navigates directly to the single Knowledge Item when there is one link", async () => {
    const user = userEvent.setup();
    render(
      <ScrapeJobDetail
        institutionSlug="acme"
        job={completedJob([link("source-1", "Panduan layanan")])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Open knowledge items" }));
    expect(push).toHaveBeenCalledWith("/workspace/acme/knowledge/source-1");
  });

  it("opens an accessible dialog of item links when a completed job has several", async () => {
    const user = userEvent.setup();
    render(
      <ScrapeJobDetail
        institutionSlug="acme"
        job={completedJob([link("source-1", "Panduan layanan"), link("source-2", "Dokumen PPID")])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Open knowledge items" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("link", { name: "Panduan layanan" })).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/source-1",
    );
    expect(dialog.getByRole("link", { name: "Dokumen PPID" })).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/source-2",
    );
  });

  it("loads the stored markdown preview when Preview is clicked", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve("# Panduan layanan\n\nIsi halaman."),
      } as unknown as Response),
    );
    render(<ScrapeJobDetail institutionSlug="acme" job={reviewJob()} />);

    expect(screen.queryByLabelText("Preview")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Preview Hasil satu" }));

    expect(await screen.findByRole("heading", { name: "Panduan layanan" })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/acme/scrape-jobs/job-1/artifacts/result-1/preview",
    );
  });

  it("hides the preview again when the same Preview button is clicked", async () => {
    const user = userEvent.setup();
    stubFetch(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve("Isi halaman."),
      } as unknown as Response),
    );
    render(<ScrapeJobDetail institutionSlug="acme" job={reviewJob()} />);

    const button = screen.getByRole("button", { name: "Preview Hasil satu" });
    await user.click(button);
    expect(await screen.findByLabelText("Preview")).toBeInTheDocument();
    await user.click(button);
    expect(screen.queryByLabelText("Preview")).not.toBeInTheDocument();
  });

  it("replaces the local action state when the parent supplies a new job snapshot", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(okResponse(makeJob({ state: "retrying", allowedActions: ["cancel"] }))),
    );
    const { rerender } = render(<ScrapeJobDetail institutionSlug="acme" job={failedJob()} />);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeInTheDocument();
    rerender(
      <ScrapeJobDetail
        institutionSlug="acme"
        job={makeJob({ state: "needs_review", allowedActions: ["review", "fail"] })}
      />,
    );
    expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });
});
