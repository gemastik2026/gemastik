import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobResultReview } from "@/components/web-scraping/job-result-review";
import type { ScrapeResultSummary } from "@/lib/web-scraping/job-types";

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

const mixedResults: ScrapeResultSummary[] = [
  makeResult({ id: "result-1", title: "Hasil satu", description: "Deskripsi satu" }),
  makeResult({ id: "result-2", title: "Hasil dua", description: "Deskripsi dua" }),
  makeResult({
    id: "result-3",
    state: "indexed",
    title: "Hasil terindeks",
    knowledgeItem: {
      sourceId: "source-1",
      title: "Panduan layanan",
      href: "/workspace/acme/knowledge/source-1",
      publicationState: "published",
    },
  }),
];

function discovery(id: string, overrides: Partial<ScrapeResultSummary> = {}): ScrapeResultSummary {
  return makeResult({
    id,
    kind: "discovery",
    state: "discovered",
    canonicalUrl: `https://maps.example.go.id/${id}`,
    title: `Discovery ${id}`,
    description: `Discovery description ${id}`,
    ...overrides,
  });
}

function stubFetch(implementation: (url: string, init?: RequestInit) => Promise<unknown>) {
  vi.stubGlobal("fetch", vi.fn(implementation));
  return vi.mocked(globalThis.fetch);
}

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: undefined });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: undefined });
});

describe("JobResultReview", () => {
  it("selects only reviewable content results and shows indexed state", () => {
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={mixedResults} />);
    expect(screen.getAllByRole("checkbox", { name: /select result/i })).toHaveLength(2);
    expect(screen.getByText("Indexed")).toBeVisible();
  });

  it("previews one selected result with its safe details and stored content", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: async () => "# Isi pratinjau",
      } as unknown as Response),
    );
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={mixedResults} />);
    expect(screen.queryByLabelText("Preview")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Preview Hasil satu" }));
    expect(screen.getByText("Deskripsi satu")).toBeVisible();
    expect(screen.getByText("text/html")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Isi pratinjau" })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/acme/scrape-jobs/job-1/artifacts/result-1/preview",
    );
  });

  it("submits explicit Approve decisions for the selected results", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(okResponse({ id: "job-1" })));
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "11111111-1111-4111-8111-111111111111",
    );
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={mixedResults} />);

    await user.click(screen.getAllByRole("checkbox", { name: /select result/i })[0]);
    await user.click(screen.getAllByRole("checkbox", { name: /select result/i })[1]);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs/job-1/review");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe("11111111-1111-4111-8111-111111111111");
    expect(headers.origin).toBe(window.location.origin);
    expect(JSON.parse(init.body as string)).toEqual({
      decisions: [
        { resultId: "result-1", decision: "approve" },
        { resultId: "result-2", decision: "approve" },
      ],
    });
  });

  it("submits explicit Reject decisions for the selected results", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(okResponse({ id: "job-1" })));
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={mixedResults} />);

    await user.click(screen.getAllByRole("checkbox", { name: /select result/i })[0]);
    await user.click(screen.getByRole("button", { name: "Reject" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      decisions: [{ resultId: "result-1", decision: "reject" }],
    });
  });

  it("bounds selection to at most 100 results and submits exactly that many", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(okResponse({ id: "job-1" })));
    const many = Array.from({ length: 101 }, (_, index) =>
      makeResult({
        id: `result-${index}`,
        title: `Hasil ${index}`,
        description: `Deskripsi ${index}`,
      }),
    );
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={many} />);

    const boxes = screen.getAllByRole("checkbox", { name: /select result/i });
    expect(boxes).toHaveLength(101);
    for (let index = 0; index < 100; index += 1) {
      fireEvent.click(boxes[index]);
    }
    expect(boxes[100]).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).decisions).toHaveLength(100);
  }, 30_000);

  it("shows per-result errors for failed results without offering review", () => {
    const results = [
      makeResult({
        id: "result-1",
        state: "failed",
        title: "Hasil gagal",
        failure: { code: "WEB_SCRAPE_ITEM_FAILED", summary: "Download failed." },
      }),
      makeResult({ id: "result-2", title: "Hasil baik" }),
    ];
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={results} />);

    expect(screen.getAllByRole("checkbox", { name: /select result/i })).toHaveLength(1);
    expect(screen.getByText("WEB_SCRAPE_ITEM_FAILED")).toBeInTheDocument();
    expect(screen.getByText("Download failed.")).toBeInTheDocument();
  });

  it("keeps indexing/rejected results read-only and shows the Knowledge link only after indexed", () => {
    const results = [
      makeResult({ id: "result-1", state: "indexing", title: "Sedang diindeks" }),
      makeResult({ id: "result-2", state: "rejected", title: "Ditolak" }),
      makeResult({
        id: "result-3",
        state: "indexed",
        title: "Terindeks",
        knowledgeItem: {
          sourceId: "source-1",
          title: "Panduan layanan",
          href: "/workspace/acme/knowledge/source-1",
          publicationState: "published",
        },
      }),
      makeResult({ id: "result-4", title: "Perlu review" }),
    ];
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={results} />);

    expect(screen.getAllByRole("checkbox", { name: /select result/i })).toHaveLength(1);
    expect(screen.getByText("Indexing")).toBeVisible();
    expect(screen.getByText("Rejected")).toBeVisible();
    const knowledgeLink = screen.getByRole("link", { name: "Panduan layanan" });
    expect(knowledgeLink).toHaveAttribute("href", "/workspace/acme/knowledge/source-1");
  });

  it("shows a safe submission error when the review request fails", async () => {
    const user = userEvent.setup();
    stubFetch(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: async () => ({
          error: "WEB_SCRAPE_REVIEW_BATCH_INVALID",
          errors: [{ field: "decisions", message: "Review batch invalid." }],
        }),
      }),
    );
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={mixedResults} />);

    await user.click(screen.getAllByRole("checkbox", { name: /select result/i })[0]);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("WEB_SCRAPE_REVIEW_BATCH_INVALID");
  });

  it("renders discovery URL, title, and description with Copy and Open", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<JobResultReview institutionSlug="acme" jobId="job-1" results={[discovery("d1")]} />);

    expect(screen.getByText("Discovery d1")).toBeInTheDocument();
    expect(screen.getByText("Discovery description d1")).toBeInTheDocument();
    expect(screen.getByText("https://maps.example.go.id/d1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("https://maps.example.go.id/d1");

    const open = screen.getByRole("link", { name: "Open" });
    expect(open).toHaveAttribute("href", "https://maps.example.go.id/d1");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("copies all discovery URLs and downloads the current discoveries as JSON", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    const createObjectURL = vi.fn((_blob: Blob) => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(
      <JobResultReview
        institutionSlug="acme"
        jobId="job-1"
        results={[discovery("d1"), discovery("d2")]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Copy All" }));
    expect(writeText).toHaveBeenCalledWith(
      "https://maps.example.go.id/d1\nhttps://maps.example.go.id/d2",
    );

    await user.click(screen.getByRole("button", { name: /Download JSON/ }));
    expect(clickSpy).toHaveBeenCalled();
    const blob = createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe("application/json");
    const payload = JSON.parse(await blob.text());
    expect(payload).toEqual([
      {
        canonicalUrl: "https://maps.example.go.id/d1",
        title: "Discovery d1",
        description: "Discovery description d1",
      },
      {
        canonicalUrl: "https://maps.example.go.id/d2",
        title: "Discovery d2",
        description: "Discovery description d2",
      },
    ]);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("submits discovery selections and renders one Scrape Job link per returned job", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(
        okResponse({
          jobs: [
            {
              id: "job-a",
              sourceUrl: "https://maps.example.go.id/d1",
              href: "/workspace/acme/knowledge/web-scraping/jobs/job-a",
            },
            {
              id: "job-b",
              sourceUrl: "https://maps.example.go.id/d2",
              href: "/workspace/acme/knowledge/web-scraping/jobs/job-b",
            },
          ],
        }),
      ),
    );
    render(
      <JobResultReview
        institutionSlug="acme"
        jobId="job-1"
        results={[discovery("d1"), discovery("d2")]}
      />,
    );

    const boxes = screen.getAllByRole("checkbox", { name: /Select discovery/ });
    await user.click(boxes[0]);
    await user.click(boxes[1]);
    await user.click(screen.getByRole("button", { name: "Scrape selected" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspaces/acme/scrape-jobs/job-1/selections");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ resultIds: ["d1", "d2"] });

    const jobLinkD1 = screen.getByRole("link", { name: "https://maps.example.go.id/d1" });
    expect(jobLinkD1).toHaveAttribute("href", "/workspace/acme/knowledge/web-scraping/jobs/job-a");
    const jobLinkD2 = screen.getByRole("link", { name: "https://maps.example.go.id/d2" });
    expect(jobLinkD2).toHaveAttribute("href", "/workspace/acme/knowledge/web-scraping/jobs/job-b");
  });
});
