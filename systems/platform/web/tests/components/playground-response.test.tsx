import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlaygroundResponse,
  readSafeApiError,
  type PlaygroundResponseState,
} from "@/components/web-scraping/playground-response";
import type {
  ScrapeJobDetailView,
  ScrapeJobCounts,
  ScrapeResultDetail,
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

const RESULTS: ScrapeResultSummary[] = [
  {
    id: "result-1",
    kind: "content",
    state: "needs_review",
    canonicalUrl: "https://example.go.id/informasi",
    finalUrl: "https://example.go.id/informasi",
    title: "Informasi terkini",
    description: null,
    mediaType: "text/html",
    byteSize: 1234,
    normalizedChecksum: "abc123",
    availableArtifacts: ["preview", "markdown", "html", "screenshot", "json"],
    retryable: false,
    failure: null,
    knowledgeItem: null,
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
  },
];

function makeJob(overrides: Partial<ScrapeJobDetailView> = {}): ScrapeJobDetailView {
  return {
    id: "job-1",
    operation: "scrape",
    sourceUrl: "https://example.go.id/informasi",
    state: "needs_review",
    counts: { ...ZERO_COUNTS, acquired: 1, needsReview: 1 },
    attemptCount: 1,
    allowedActions: ["review", "fail"],
    failure: null,
    optionsPurgedAt: null,
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
    attempts: [],
    results: { items: RESULTS, nextCursor: null },
    knowledgeLinks: [],
    reviewedAt: null,
    terminalAt: null,
    ...overrides,
  };
}

function makeJsonDetail(overrides: Partial<ScrapeResultDetail> = {}): ScrapeResultDetail {
  return {
    ...RESULTS[0],
    markdownExcerpt: "Beberapa paragraf",
    links: ["https://example.go.id/lain"],
    images: ["https://images.example.go.id/logo.png"],
    attributes: [],
    metadata: { "Content-Type": "text/html", views: 12 },
    ...overrides,
  };
}

function renderResponse(state: PlaygroundResponseState) {
  return render(<PlaygroundResponse state={state} institutionSlug="ppid" />);
}

function stubJsonAndTextFetch(detail: ScrapeResultDetail, textByArtifact: Record<string, string>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const artifact = url.searchParams.get("artifact");
      if (artifact === "json") {
        return {
          ok: true,
          status: 200,
          json: async () => detail,
          text: async () => JSON.stringify(detail),
        } as unknown as Response;
      }
      const text = textByArtifact[artifact ?? ""];
      return {
        ok: true,
        status: 200,
        text: async () => text,
        json: async () => ({}),
      } as unknown as Response;
    }),
  );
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
});

describe("PlaygroundResponse", () => {
  it("shows a hint when idle", () => {
    renderResponse({ kind: "idle" });
    expect(screen.getByText("No job yet")).toBeInTheDocument();
  });

  it("shows progress while submitting", () => {
    renderResponse({ kind: "submitting" });
    expect(screen.getByText("Creating job…")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Creating job" })).toBeInTheDocument();
  });

  it("shows a safe error with code, message, and field errors", () => {
    renderResponse({
      kind: "error",
      error: {
        status: 400,
        code: "INVALID_REQUEST_BODY",
        message: "The request body is invalid.",
        fieldErrors: { sourceUrl: ["Enter a valid URL."] },
      },
    });
    expect(screen.getByRole("alert", { name: "Request error" })).toHaveTextContent(
      "INVALID_REQUEST_BODY",
    );
    expect(screen.getByText("The request body is invalid.")).toBeInTheDocument();
    expect(screen.getByText(/Enter a valid URL/)).toBeInTheDocument();
  });

  it("shows queued/progress state with aggregate counts", () => {
    renderResponse({
      kind: "job",
      job: makeJob({ state: "scraping" }),
      selectedResultId: null,
    });
    expect(screen.getByText("scraping")).toBeInTheDocument();
    expect(screen.getByText("Acquired")).toBeInTheDocument();
  });

  it("shows a waiting message for an active job with no results", () => {
    renderResponse({
      kind: "job",
      job: makeJob({ state: "queued", results: { items: [], nextCursor: null } }),
      selectedResultId: null,
    });
    expect(screen.getByText("Waiting for results")).toBeInTheDocument();
  });

  it("shows completed/purged state", () => {
    renderResponse({
      kind: "job",
      job: makeJob({ state: "completed", optionsPurgedAt: "2026-08-01T00:05:00Z" }),
      selectedResultId: null,
    });
    expect(screen.getByText("completed")).toBeInTheDocument();
    expect(screen.getByText("Purged")).toBeInTheDocument();
  });

  it("lists partial-success results", () => {
    renderResponse({
      kind: "job",
      job: makeJob(),
      selectedResultId: null,
    });
    expect(screen.getByText("Informasi terkini")).toBeInTheDocument();
  });

  it("derives result tabs from available formats and omits absent ones", async () => {
    renderResponse({
      kind: "job",
      job: makeJob({
        results: {
          items: [{ ...RESULTS[0], availableArtifacts: ["markdown", "html", "json"] }],
          nextCursor: null,
        },
      }),
      selectedResultId: null,
    });
    expect(screen.getByRole("tab", { name: "Markdown" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "HTML" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Links" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Images" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Metadata" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "JSON" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Preview" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Screenshot" })).not.toBeInTheDocument();
  });

  it("renders Preview and Screenshot from same-origin artifact responses", async () => {
    stubJsonAndTextFetch(makeJsonDetail(), { preview: "Sanitized preview content" });
    const user = userEvent.setup();
    renderResponse({
      kind: "job",
      job: makeJob({ results: { items: [RESULTS[0]], nextCursor: null } }),
      selectedResultId: null,
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    expect(screen.getByRole("tab", { name: "Preview" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Sanitized preview content")).toBeInTheDocument());
    const previewCall = fetchMock.mock.calls[0] as unknown as [string];
    const previewUrl = new URL(previewCall[0], "http://localhost");
    expect(previewUrl.pathname).toBe("/api/workspaces/ppid/scrape-jobs/job-1");
    expect(previewUrl.searchParams.get("resultId")).toBe("result-1");
    expect(previewUrl.searchParams.get("artifact")).toBe("preview");
    await user.click(screen.getByRole("tab", { name: "Screenshot" }));
    const screenshot = screen.getByRole("img", { name: "Stored result screenshot" });
    expect(screenshot).toHaveAttribute(
      "src",
      expect.stringContaining("/api/workspaces/ppid/scrape-jobs/job-1"),
    );
    expect((screenshot as HTMLImageElement).src).not.toContain("images.example.go.id");
  });

  it("lists Links with external targets that use noopener and noreferrer", async () => {
    stubJsonAndTextFetch(makeJsonDetail(), {});
    const user = userEvent.setup();
    renderResponse({
      kind: "job",
      job: makeJob(),
      selectedResultId: null,
    });
    await user.click(screen.getByRole("tab", { name: "Links" }));
    const link = await screen.findByRole("link", { name: "https://example.go.id/lain" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("lists validated image URLs with Copy/Open and never embeds remote img elements", async () => {
    stubJsonAndTextFetch(makeJsonDetail(), {});
    const user = userEvent.setup();
    const writeText = stubClipboard();
    const { container } = renderResponse({
      kind: "job",
      job: makeJob(),
      selectedResultId: null,
    });
    await user.click(screen.getByRole("tab", { name: "Images" }));
    const row = (await screen.findByText("https://images.example.go.id/logo.png")).closest("div");
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent("https://images.example.go.id/logo.png");
    expect(container.querySelector("img")).toBeNull();
    const open = within(row!).getByRole("link", { name: "Open" });
    expect(open).toHaveAttribute("href", "https://images.example.go.id/logo.png");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(within(row!).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("https://images.example.go.id/logo.png");
    expect(within(row!).getByRole("status")).toHaveTextContent("Copied");
  });

  it("shows the raw JSON artifact in the JSON tab", async () => {
    stubJsonAndTextFetch(makeJsonDetail(), {});
    const user = userEvent.setup();
    renderResponse({
      kind: "job",
      job: makeJob(),
      selectedResultId: null,
    });
    await user.click(screen.getByRole("tab", { name: "JSON" }));
    expect(await screen.findByText(/Beberapa paragraf/)).toBeInTheDocument();
  });

  it("does not render absent raw HTML as its own tab", () => {
    renderResponse({
      kind: "job",
      job: makeJob({
        results: { items: [{ ...RESULTS[0], availableArtifacts: ["preview"] }], nextCursor: null },
      }),
      selectedResultId: null,
    });
    expect(screen.getByRole("tab", { name: "Preview" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "HTML" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Raw HTML" })).not.toBeInTheDocument();
  });
});

describe("readSafeApiError", () => {
  it("parses the safe error envelope and attaches the status", async () => {
    const response = {
      status: 400,
      json: async () => ({
        code: "INVALID_REQUEST_BODY",
        message: "The request body is invalid.",
        fieldErrors: { sourceUrl: ["Enter a valid URL."] },
      }),
    } as unknown as Response;
    await expect(readSafeApiError(response)).resolves.toEqual({
      status: 400,
      code: "INVALID_REQUEST_BODY",
      message: "The request body is invalid.",
      fieldErrors: { sourceUrl: ["Enter a valid URL."] },
    });
  });

  it("maps the real API error envelope into SafeApiError", async () => {
    const response = {
      status: 400,
      json: async () => ({
        error: "WEB_SCRAPE_URL_POLICY",
        errors: [
          { field: "sourceUrl", message: "Only public HTTP(S) URLs are allowed." },
          { field: "options.additionalFormats", message: "Choose one screenshot mode." },
        ],
      }),
    } as unknown as Response;
    await expect(readSafeApiError(response)).resolves.toEqual({
      status: 400,
      code: "WEB_SCRAPE_URL_POLICY",
      message: "Permintaan ditolak.",
      fieldErrors: {
        sourceUrl: ["Only public HTTP(S) URLs are allowed."],
        "options.additionalFormats": ["Choose one screenshot mode."],
      },
    });
  });

  it("returns a stable generic error when the body is not a known envelope", async () => {
    const response = {
      status: 500,
      json: async () => ({ unexpected: true }),
    } as unknown as Response;
    await expect(readSafeApiError(response)).resolves.toEqual({
      status: 500,
      code: "REQUEST_FAILED",
      message: "Permintaan ditolak.",
      fieldErrors: {},
    });
  });

  it("does not throw when the body is not JSON", async () => {
    const response = {
      status: 502,
      json: async () => {
        throw new Error("invalid json");
      },
    } as unknown as Response;
    await expect(readSafeApiError(response)).resolves.toEqual({
      status: 502,
      code: "REQUEST_FAILED",
      message: "Permintaan ditolak.",
      fieldErrors: {},
    });
  });
});
