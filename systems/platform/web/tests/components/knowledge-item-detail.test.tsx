import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KnowledgeItemDetail } from "@/components/knowledge/knowledge-item-detail";
import type { KnowledgeItemDetailView } from "@/lib/knowledge/types";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function base(overrides: Partial<KnowledgeItemDetailView> = {}): KnowledgeItemDetailView {
  return {
    ...{
      id: "source-1",
      title: "Panduan layanan",
      kind: "web",
      status: "ready",
      publicationState: "unpublished",
      pendingAction: null,
      indexedRevisionId: "rev-1",
      activeRevisionId: null,
      updatedAt: "2026-08-02T00:00:00Z",
      mimeType: "text/markdown",
      byteSize: 1024,
      sourceUrl: null,
      isActive: true,
      errorCode: null,
      errorMessage: null,
      editVersion: 1,
      latestRevisionId: "rev-1",
      checksum: "cafe1234",
      indexedAt: "2026-08-01T00:00:00Z",
      sourceJob: { id: "job-1", href: "/workspace/acme/knowledge/web-scraping/jobs/job-1" },
      sourceResultId: "result-1",
      canonicalUrl: "https://example.go.id/informasi",
      finalUrl: "https://example.go.id/informasi?ref=1",
      preview: { mediaType: "text/markdown", text: "# Ringkasan\nKonten sanitasi." },
      availableAction: "publish",
      publicationFailure: null,
      reviewAvailable: false,
      reviewStatus: null,
      reviewError: null,
    },
    ...overrides,
  };
}

function stubFetch(implementation: (url: string, init?: RequestInit) => Promise<unknown>) {
  vi.stubGlobal("fetch", vi.fn(implementation));
  return vi.mocked(globalThis.fetch);
}

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
}

function nonOkResponse(body: unknown, status: number): Response {
  return { ok: false, status, json: () => Promise.resolve(body) } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  refresh.mockClear();
});

describe("KnowledgeItemDetail", () => {
  it("shows Publish for an unpublished item and never lifecycle actions", () => {
    render(<KnowledgeItemDetail institutionSlug="acme" item={base()} />);
    expect(screen.getByRole("button", { name: "Publish" })).toBeVisible();
    for (const forbidden of ["Retry", "Review", "Cancel", "Fail", "Reindex", "Replace", "Delete"]) {
      expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
    }
  });

  it("renders only Unpublish for a published item", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationState: "published",
          activeRevisionId: "rev-1",
          availableAction: "unpublish",
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Unpublish" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    for (const forbidden of ["Retry", "Review", "Cancel", "Fail", "Reindex", "Replace", "Delete"]) {
      expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
    }
  });

  it("shows scraped provenance: job/result URL, canonical/final URL, checksum, revisions, timestamps, and a sanitized preview", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationState: "published",
          activeRevisionId: "rev-1",
          availableAction: "unpublish",
        })}
      />,
    );
    expect(screen.getByRole("link", { name: "job-1" })).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/web-scraping/jobs/job-1",
    );
    expect(screen.getByText("https://example.go.id/informasi")).toBeInTheDocument();
    expect(screen.getByText("https://example.go.id/informasi?ref=1")).toBeInTheDocument();
    expect(screen.getByText("cafe1234")).toBeInTheDocument();
    expect(screen.getAllByText("rev-1").length).toBeGreaterThan(0);
    expect(screen.getByText("result-1")).toBeInTheDocument();
    expect(screen.getByText(/# Ringkasan/)).toBeInTheDocument();
  });

  it("shows enriched parser output and the original file link for image items", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          kind: "file",
          sourceJob: null,
          sourceResultId: null,
          canonicalUrl: null,
          finalUrl: null,
          preview: {
            mediaType: "text/markdown",
            text: "# Alur PPID\n\n> Visual: diagram alur PPID dari kiri ke kanan.",
          },
        })}
      />,
    );

    expect(screen.getByText("Hasil parser & deskripsi visual")).toBeInTheDocument();
    expect(screen.getAllByText(/diagram alur PPID/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Lihat file asli" })).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/source-1/original",
    );
    expect(screen.getByText("Markdown mentah")).toBeInTheDocument();
  });

  it("shows an explicit empty state when a file has no parser preview", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          kind: "file",
          sourceJob: null,
          sourceResultId: null,
          canonicalUrl: null,
          finalUrl: null,
          preview: { mediaType: "text/plain", text: "" },
        })}
      />,
    );

    expect(screen.getByText(/Pratinjau belum tersedia/)).toBeInTheDocument();
  });

  it("does not offer Publish until the indexed artifact is available", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          status: "awaiting_review",
          publicationState: "unpublished",
          indexedRevisionId: null,
          availableAction: null,
          preview: { mediaType: "text/plain", text: "" },
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Publish tersedia setelah sumber memiliki artefak indeks/),
    ).toBeVisible();
    expect(screen.getByText(/Belum terindeks/)).toBeVisible();
  });

  it("builds the original file link from the Platform route", () => {
    render(
      <KnowledgeItemDetail
        routeContext={{
          portal: "platform",
          basePath: "/platform/knowledge",
          apiBasePath: "/api/platform/knowledge",
        }}
        item={base({ kind: "file" })}
      />,
    );

    expect(screen.getByRole("link", { name: "Lihat file asli" })).toHaveAttribute(
      "href",
      "/platform/knowledge/source-1/original",
    );
  });

  it("shows pending Publish/Unpublish as progress while the prior stable state remains understandable", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationState: "unpublished",
          pendingAction: "publish",
          availableAction: "publish",
        })}
      />,
    );
    expect(screen.getByText("Publikasi sedang diproses…")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Publish" });
    expect(button).toBeDisabled();
    expect(screen.getByText("Unpublished")).toBeInTheDocument();
  });

  it("explains that Unpublish then Publish serves the newer indexed revision", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationState: "published",
          activeRevisionId: "rev-1",
          indexedRevisionId: "rev-2",
          availableAction: "unpublish",
        })}
      />,
    );
    expect(screen.getByText(/Unpublish lalu Publish/)).toBeInTheDocument();
  });

  it("shows stable error and retry copy for a failed publication", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationFailure: { code: "PUBLISH_FAILED", summary: "Publikasi dibatalkan." },
        })}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("PUBLISH_FAILED");
    expect(alert).toHaveTextContent("Publikasi dibatalkan.");
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
  });

  it("calls the exact same-origin publication endpoint with a fresh idempotency key and refreshes", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() =>
      Promise.resolve(
        okResponse({
          sourceId: "source-1",
          publicationState: "unpublished",
          pendingAction: "publish",
        }),
      ),
    );
    render(<KnowledgeItemDetail institutionSlug="acme" item={base()} />);

    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspaces/acme/knowledge/source-1/publish");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers["origin"]).toBe(window.location.origin);
    expect(JSON.parse(init.body as string)).toEqual({});
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
  });

  it("shows retry copy when the publication request is rejected", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => Promise.resolve(nonOkResponse({}, 403)));
    render(<KnowledgeItemDetail institutionSlug="acme" item={base()} />);

    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Permintaan ditolak.");
    expect(alert).toHaveTextContent(/lagi untuk mencoba ulang/);
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("disables the button while a publication is pending", () => {
    render(
      <KnowledgeItemDetail
        institutionSlug="acme"
        item={base({
          publicationState: "published",
          activeRevisionId: "rev-1",
          pendingAction: "unpublish",
          availableAction: "unpublish",
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Unpublish" })).toBeDisabled();
    expect(screen.getByText("Penarikan publikasi sedang diproses…")).toBeInTheDocument();
  });

  it("refreshes while a publication is pending so the completed job can re-enable the action", () => {
    vi.useFakeTimers();
    try {
      render(
        <KnowledgeItemDetail
          institutionSlug="acme"
          item={base({
            pendingAction: "publish",
          })}
        />,
      );

      expect(refresh).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
