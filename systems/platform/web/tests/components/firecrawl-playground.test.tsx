import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FirecrawlPlayground } from "@/components/web-scraping/firecrawl-playground";
import { useScrapeJobPolling } from "@/components/web-scraping/use-scrape-job-polling";
import { POLL_DELAYS_MS } from "@/hooks/use-visibility-polling";
import type { ScrapeJobDetailView, ScrapeJobCounts } from "@/lib/web-scraping/job-types";
import { z } from "zod";
import { headerValue, jsonResponse, parseJson, parseJsonValue } from "../helpers/http";

const ZERO_COUNTS: ScrapeJobCounts = {
  discovered: 0,
  acquired: 0,
  failed: 0,
  needsReview: 0,
  indexing: 0,
  indexed: 0,
  rejected: 0,
};

function makeJob(overrides: Partial<ScrapeJobDetailView> = {}): ScrapeJobDetailView {
  return {
    id: "job-1",
    operation: "scrape",
    sourceUrl: "https://example.go.id/informasi",
    state: "queued",
    counts: ZERO_COUNTS,
    attemptCount: 1,
    allowedActions: ["cancel"],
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

async function addValue(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const input = screen.getByLabelText(label);
  await user.click(input);
  fireEvent.change(input, { target: { value } });
  const field = input.closest('[data-slot="field"]');
  const addButton = field?.querySelector('[data-slot="button"]');
  if (addButton) await user.click(addButton);
}

function stubFetch(implementation: (url: string, init?: RequestInit) => Promise<unknown>) {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function okResponse(body: unknown): Response {
  return jsonResponse(body, 201);
}

const crawlSubmissionSchema = z.object({
  operation: z.literal("crawl"),
  options: z.object({ autoPublish: z.boolean() }),
});

function requireHtmlElement(value: Element | null): HTMLElement {
  if (!(value instanceof HTMLElement)) throw new Error("Elemen HTML tidak tersedia");
  return value;
}

describe("FirecrawlPlayground forms and composition", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders only the approved Scrape controls and omits unsupported ones", () => {
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    expect(screen.getByLabelText("Public URL")).toBeInTheDocument();
    for (const label of [
      "HTML",
      "Raw HTML",
      "Links",
      "Images",
      "Screenshot",
      "Full page screenshot",
      "Attributes",
      "Metadata",
    ]) {
      expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
    }
    for (const label of ["Only main content", "Mobile emulation", "Block ads"]) {
      expect(screen.getByRole("switch", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("switch", { name: "Parse PDF" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Wait (ms)")).toBeInTheDocument();
    expect(screen.getByLabelText("Timeout (ms)")).toBeInTheDocument();
    expect(screen.getByLabelText("Include selectors")).toBeInTheDocument();
    expect(screen.getByLabelText("Exclude selectors")).toBeInTheDocument();
    expect(screen.getByLabelText("Attribute selector")).toBeInTheDocument();
    expect(screen.getByLabelText("Attribute name")).toBeInTheDocument();

    for (const label of [
      "API key",
      "Authorization",
      "Headers",
      "Custom headers",
      "JavaScript",
      "Scripts",
      "Allow external links",
      "External domains",
      "Extract",
      "Search",
      "Schedule",
      "Retention",
      "Webhook",
    ]) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: label })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: label })).not.toBeInTheDocument();
    }
  });

  it("explains Markdown is always included and cannot be disabled", () => {
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    expect(
      screen.getByText("Markdown is always included in the stored result."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /markdown/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /markdown/i })).not.toBeInTheDocument();
  });

  it("renders only the approved Crawl controls including the nested Scrape section", async () => {
    const user = userEvent.setup();
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await user.click(screen.getByRole("tab", { name: "Crawl" }));
    expect(screen.getByLabelText("Base URL")).toBeInTheDocument();
    expect(screen.getByLabelText("Include paths")).toBeInTheDocument();
    expect(screen.getByLabelText("Exclude paths")).toBeInTheDocument();
    expect(screen.getByLabelText("Maximum path depth")).toBeInTheDocument();
    expect(screen.getByLabelText("Maximum discovery depth")).toBeInTheDocument();
    expect(screen.getByLabelText("Page limit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Include" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Ignore query parameters" })).toBeInTheDocument();
    expect(screen.getByLabelText("Allowed subdomains")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Scrape options" })).toBeInTheDocument();
    for (const label of [
      "API key",
      "Headers",
      "JavaScript",
      "Extract",
      "Search",
      "Schedule",
      "Retention",
    ]) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    }
  });

  it("shows automatic publication and submits it as the Crawl policy", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(okResponse(makeJob({ state: "queued", operation: "crawl" }))),
    );
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "11111111-1111-4111-8111-111111111111",
    );
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await user.click(screen.getByRole("tab", { name: "Crawl" }));
    expect(
      screen.getByText("Successful Crawl documents are indexed and published automatically."),
    ).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Base URL"),
      "https://ppid.bojonegorokab.go.id/dokumen-publik",
    );
    await user.click(screen.getByRole("button", { name: "Start job" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [, init] = requiredValue(fetchMock.mock.calls[0]);
    const body = parseJson(requiredValue(init).body, crawlSubmissionSchema);
    expect(body.operation).toBe("crawl");
    expect(body.options.autoPublish).toBe(true);
  });

  it("renders only the approved Map controls", async () => {
    const user = userEvent.setup();
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await user.click(screen.getByRole("tab", { name: "Map" }));
    expect(screen.getByLabelText("Base URL")).toBeInTheDocument();
    expect(screen.getByLabelText("Search terms")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Include" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Include subdomains" })).toBeInTheDocument();
    expect(screen.getByLabelText("Page limit")).toBeInTheDocument();
    expect(screen.getByLabelText("Timeout (ms)")).toBeInTheDocument();
    expect(screen.queryByLabelText("Allowed subdomains")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Scrape options" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search")).not.toBeInTheDocument();
  });

  it("retains selector, path, and subdomain repeater values across operation tabs", async () => {
    const user = userEvent.setup();
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await addValue(user, "Include selectors", ".content");
    await user.click(screen.getByRole("tab", { name: "Crawl" }));
    await addValue(user, "Include paths", "/informasi");
    await addValue(user, "Allowed subdomains", "sub.example.go.id");
    await user.click(screen.getByRole("tab", { name: "Map" }));
    await user.click(screen.getByRole("tab", { name: "Scrape" }));
    expect(screen.getByText(".content")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Crawl" }));
    expect(screen.getByText("/informasi")).toBeInTheDocument();
    expect(screen.getByText("sub.example.go.id")).toBeInTheDocument();
  });

  it("composes request before response with a stable desktop grid", () => {
    const { container } = render(<FirecrawlPlayground institutionSlug="ppid" />);
    expect(container.innerHTML).toContain("lg:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)]");
    const cards = container.querySelectorAll('[data-slot="card"]');
    expect(cards.length).toBeGreaterThanOrEqual(2);
    expect(cards[0]).toHaveTextContent("Start a Scrape Job");
    expect(cards[1]).toHaveTextContent("Response");
  });

  it("submits only the strict operation payload with a fresh UUID idempotency header", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(okResponse(makeJob({ state: "queued" }))));
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "11111111-1111-4111-8111-111111111111",
    );
    const onJobCreated = vi.fn();
    render(<FirecrawlPlayground institutionSlug="ppid" onJobCreated={onJobCreated} />);
    await user.type(screen.getByLabelText("Public URL"), "https://example.go.id/informasi");
    await user.click(screen.getByRole("button", { name: "Start job" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = requiredValue(fetchMock.mock.calls[0]);
    expect(url).toBe("/api/workspaces/ppid/scrape-jobs");
    expect(requiredValue(init).method).toBe("POST");
    expect(headerValue(requiredValue(init).headers, "Idempotency-Key")).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(headerValue(requiredValue(init).headers, "Origin")).toBe(window.location.origin);
    const body = parseJsonValue(requiredValue(init).body);
    expect(body).toEqual({
      operation: "scrape",
      sourceUrl: "https://example.go.id/informasi",
      options: {
        additionalFormats: [],
        onlyMainContent: true,
        includeSelectors: [],
        excludeSelectors: [],
        waitMs: 0,
        timeoutMs: 30_000,
        mobile: false,
        blockAds: true,
        parsePdf: false,
        attributes: [],
      },
    });
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(
      /(apikey|authorization|headers|scripts|javascript|allowexternallinks|extract|search|schedule|retention|webhook)/,
    );
    expect(onJobCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "job-1" }));
  });

  it("blocks invalid submissions client-side and attaches the error to the field", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(okResponse(makeJob())));
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await user.type(screen.getByLabelText("Public URL"), "ftp://not-public.example");
    await user.click(screen.getByRole("button", { name: "Start job" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Public URL").closest('[data-slot="field"]')).toHaveAttribute(
      "data-invalid",
      "true",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/only https?/i);
  });

  it("keeps server field errors visible and associated with their fields", async () => {
    const user = userEvent.setup();
    stubFetch(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: () =>
          Promise.resolve({
            error: "WEB_SCRAPE_URL_POLICY",
            errors: [{ field: "sourceUrl", message: "Only public HTTP(S) URLs are allowed." }],
          }),
      }),
    );
    render(<FirecrawlPlayground institutionSlug="ppid" />);
    await user.type(screen.getByLabelText("Public URL"), "https://example.go.id/informasi");
    await user.click(screen.getByRole("button", { name: "Start job" }));
    await waitFor(() =>
      expect(screen.getByRole("alert", { name: "Request error" })).toBeInTheDocument(),
    );
    expect(screen.getByText("WEB_SCRAPE_URL_POLICY")).toBeInTheDocument();
    expect(screen.getByText("Permintaan ditolak.")).toBeInTheDocument();
    const urlField = screen.getByLabelText("Public URL").closest('[data-slot="field"]');
    expect(urlField).toHaveAttribute("data-invalid", "true");
    expect(within(requireHtmlElement(urlField)).getByRole("alert")).toHaveTextContent(
      "Only public HTTP(S) URLs are allowed.",
    );
    expect(screen.getByLabelText("Public URL")).toHaveValue("https://example.go.id/informasi");
  });
});

describe("useScrapeJobPolling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("polls the same-origin job detail endpoint", async () => {
    vi.useFakeTimers();
    const fetchJob = vi
      .fn<() => Promise<ScrapeJobDetailView>>()
      .mockResolvedValue(makeJob({ state: "scraping", updatedAt: "t1" }));
    stubFetch((url: string) =>
      Promise.resolve().then(() => {
        expect(url).toBe("/api/workspaces/ppid/scrape-jobs/job-1");
        return { ok: true, json: () => Promise.resolve(fetchJob()) };
      }),
    );
    renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "scraping", updatedAt: "t1" }),
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchJob).toHaveBeenCalled();
  });

  it("uses exact bounded backoff and resets after a state change", async () => {
    expect(POLL_DELAYS_MS).toEqual([1_000, 1_500, 2_500, 4_000, 8_000]);
    vi.useFakeTimers();
    const jobs = [
      makeJob({ state: "queued", updatedAt: "t0" }),
      makeJob({ state: "queued", updatedAt: "t0" }),
      makeJob({ state: "scraping", updatedAt: "t1" }),
      makeJob({ state: "scraping", updatedAt: "t1" }),
    ];
    const fetchJob = vi.fn(() =>
      Promise.resolve(jobs.shift() ?? makeJob({ state: "scraping", updatedAt: "t1" })),
    );
    stubFetch(() => Promise.resolve({ ok: true, json: () => Promise.resolve(fetchJob()) }));
    renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "queued", updatedAt: "t0" }),
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchJob).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(fetchJob).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchJob).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(fetchJob.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it("aborts a stale in-flight request when refreshed", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    stubFetch((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    });
    const { result } = renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "queued", updatedAt: "t0" }),
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(signals).toHaveLength(1);
    expect(requiredValue(signals[0]).aborted).toBe(false);
    act(() => {
      result.current.refresh();
    });
    expect(requiredValue(signals[0]).aborted).toBe(true);
  });

  it("pauses polling while the document is hidden and resumes on visibility", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    const fetchJob = vi
      .fn<() => Promise<ScrapeJobDetailView>>()
      .mockResolvedValue(makeJob({ state: "scraping", updatedAt: "t1" }));
    stubFetch(() => Promise.resolve({ ok: true, json: () => Promise.resolve(fetchJob()) }));
    renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "scraping", updatedAt: "t1" }),
      }),
    );
    expect(POLL_DELAYS_MS).toEqual([1_000, 1_500, 2_500, 4_000, 8_000]);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchJob).not.toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
  });

  it("stops polling when the job reaches a terminal state", async () => {
    vi.useFakeTimers();
    const fetchJob = vi
      .fn<() => Promise<ScrapeJobDetailView>>()
      .mockResolvedValue(makeJob({ state: "needs_review", updatedAt: "t2" }));
    stubFetch(() => Promise.resolve({ ok: true, json: () => Promise.resolve(fetchJob()) }));
    renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "scraping", updatedAt: "t1" }),
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
  });

  it("switches jobs immediately and ignores a late response from the previous job", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    let resolveFirst: ((value: unknown) => void) | undefined;
    const firstJob = makeJob({ id: "job-a", state: "queued", updatedAt: "a" });
    const nextInitial = makeJob({ id: "job-b", state: "scraping", updatedAt: "b0" });
    const nextPolled = makeJob({ id: "job-b", state: "scraping", updatedAt: "b1" });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        if (url.endsWith("/job-a")) {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(nextPolled) });
      }),
    );
    const { result, rerender } = renderHook(
      (input: { jobId: string; initial: ScrapeJobDetailView }) =>
        useScrapeJobPolling({ institutionSlug: "ppid", ...input }),
      { initialProps: { jobId: "job-a", initial: firstJob } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(signals).toHaveLength(1);
    expect(result.current.data?.id).toBe("job-a");
    rerender({ jobId: "job-b", initial: nextInitial });
    expect(result.current.data?.id).toBe("job-b");
    expect(result.current.data?.updatedAt).toBe("b0");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(signals).toHaveLength(2);
    expect(requiredValue(signals[0]).aborted).toBe(true);
    expect(result.current.data?.updatedAt).toBe("b1");
    await act(async () => {
      resolveFirst?.({ ok: true, json: () => Promise.resolve(firstJob) });
      await Promise.resolve();
    });
    expect(result.current.data?.id).toBe("job-b");
    expect(result.current.data?.updatedAt).toBe("b1");
  });

  it("aborts an in-flight poll and ignores its late response after unmount", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    let resolvePending: ((value: unknown) => void) | undefined;
    const fetchJob = vi.fn();
    stubFetch((_url, init) => {
      if (init?.signal) signals.push(init.signal);
      fetchJob();
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    });
    const { result, unmount } = renderHook(() =>
      useScrapeJobPolling({
        institutionSlug: "ppid",
        jobId: "job-1",
        initial: makeJob({ state: "queued", updatedAt: "t0" }),
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
    unmount();
    expect(requiredValue(signals[0]).aborted).toBe(true);
    await act(async () => {
      resolvePending?.({ ok: true, json: () => Promise.resolve(makeJob({ state: "completed" })) });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(fetchJob).toHaveBeenCalledTimes(1);
    expect(result.current.data?.state).toBe("queued");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
