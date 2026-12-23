import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { KnowledgeSourceDetail } from "@/components/knowledge/knowledge-source-detail";
import type {
  KnowledgeProcessingSnapshot,
  KnowledgeSaveResult,
  KnowledgeSourceDetail as Detail,
} from "@/lib/knowledge/types";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const baseDetail: Extract<Detail, { contentState: "available" }> = {
  id: "source-1",
  title: "Judul awal",
  kind: "file",
  status: "ready",
  updatedAt: "2026-08-01T00:00:00Z",
  mimeType: "application/pdf",
  byteSize: 2048,
  sourceUrl: null,
  errorCode: null,
  errorMessage: null,
  isActive: true,
  editVersion: 3,
  latestRevisionId: "rev-3",
  activeRevisionId: "rev-2",
  latestRevision: {
    id: "rev-3",
    revisionNumber: 3,
    status: "ready",
    createdAt: "2026-08-01T00:00:00Z",
    supersededAt: null,
  },
  activeRevision: {
    id: "rev-2",
    revisionNumber: 2,
    status: "ready",
    createdAt: "2026-08-01T00:00:00Z",
    supersededAt: null,
  },
  latestJob: null,
  reviewAvailable: false,
  contentState: "available",
  markdown: "# Isi awal",
};

const statusSnapshot: KnowledgeProcessingSnapshot = {
  sourceStatus: "ready",
  updatedAt: "2026-08-01T00:00:00Z",
  editVersion: 3,
  latestRevisionId: "rev-3",
  activeRevisionId: "rev-2",
  latestRevision: baseDetail.latestRevision,
  activeRevision: baseDetail.activeRevision,
  latestJob: null,
};

type RenderOptions = {
  detail?: Partial<Detail> | undefined;
  saveAction?: (() => Promise<KnowledgeSaveResult>) | undefined;
  detailAction?: ((sourceId: string) => Promise<Detail>) | undefined;
  statusAction?: ((sourceId: string) => Promise<KnowledgeProcessingSnapshot>) | undefined;
  deleteAction?: ((sourceId: string) => Promise<void>) | undefined;
};

function mergeDetail(patch: Partial<Detail> | undefined): Detail {
  if (!patch) return baseDetail;
  const merged = { ...baseDetail, ...patch };
  if (merged.contentState === "content_unavailable") {
    return { ...merged, contentState: "content_unavailable", markdown: null };
  }
  return {
    ...merged,
    contentState: "available",
    markdown: merged.markdown ?? baseDetail.markdown,
  };
}

function renderDetail(options: RenderOptions = {}) {
  const detail = mergeDetail(options.detail);
  const saveAction =
    options.saveAction ??
    vi.fn().mockResolvedValue({
      revisionId: "rev-4",
      editVersion: 4,
      jobId: "job-4",
      status: "indexing",
    });
  const detailAction = options.detailAction ?? vi.fn().mockResolvedValue(detail);
  const statusAction = options.statusAction ?? vi.fn().mockResolvedValue(statusSnapshot);
  const deleteAction = options.deleteAction ?? vi.fn().mockResolvedValue(undefined);
  render(
    <KnowledgeSourceDetail
      institutionSlug="acme"
      detail={detail}
      saveAction={saveAction}
      detailAction={detailAction}
      statusAction={statusAction}
      deleteAction={deleteAction}
    />,
  );
  return { saveAction, detailAction, statusAction, deleteAction };
}

describe("KnowledgeSourceDetail", () => {
  it("renders the complete editable workspace for a stored file source", () => {
    renderDetail();
    expect(screen.getByRole("textbox", { name: "Judul Knowledge" })).toHaveValue("Judul awal");
    expect(screen.getByRole("textbox", { name: "Markdown Knowledge" })).toHaveValue("# Isi awal");
    expect(screen.getByText("File")).toBeVisible();
    expect(screen.getByText("Versi terlihat: 3")).toBeVisible();
    expect(screen.getByText("Versi melayani Gov-Agent: 2")).toBeVisible();
    expect(screen.queryByText("Ganti file")).toBeNull();
    expect(screen.queryByText("Parsing ulang")).toBeNull();
    expect(screen.queryByText("Reset ke hasil parser")).toBeNull();
    expect(screen.queryByRole("button", { name: "Indeks ulang" })).toBeNull();
  });

  it("places metadata in a desktop aside after the editor in mobile flow order", () => {
    renderDetail();
    const main = screen.getByTestId("knowledge-main");
    const aside = screen.getByTestId("knowledge-aside");
    expect(aside).toBeInstanceOf(HTMLElement);
    expect(main).toHaveClass("order-1");
    expect(aside).toHaveClass("order-2");
    expect(main).toHaveClass("lg:order-none");
    expect(aside).toHaveClass("lg:order-none");
  });

  it("renders a stored url source read-only without an editor", () => {
    renderDetail({
      detail: {
        kind: "url",
        sourceUrl: "https://contoh.example/artikel",
        contentState: "available",
        markdown: "# Artikel lama\n\nIsi artikel",
      },
    });
    expect(screen.getByRole("heading", { name: "Artikel lama" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Markdown Knowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Simpan & indeks ulang" })).toBeNull();
    expect(screen.getByText("https://contoh.example/artikel")).toBeVisible();
    expect(screen.getByText("URL", { selector: "dt" })).toBeVisible();
  });

  it("links the original artifact only for an authorized file source", () => {
    renderDetail();
    const link = screen.getByRole("link", { name: "Lihat file asli" });
    expect(link).toHaveAttribute("href", "/workspace/acme/knowledge/source-1/original");
    expect(screen.getByText("File asli")).toBeVisible();
  });

  it("does not link an original artifact for a text source", () => {
    renderDetail({ detail: { kind: "text", mimeType: "text/plain" } });
    expect(screen.queryByRole("link", { name: "Lihat file asli" })).toBeNull();
  });

  it("shows only the parser review link when content is unavailable but reviewable", () => {
    renderDetail({
      detail: { contentState: "content_unavailable", markdown: null, reviewAvailable: true },
    });
    expect(screen.getByRole("link", { name: "Tinjau hasil parser" })).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/source-1/review",
    );
    expect(screen.queryByRole("textbox", { name: "Markdown Knowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Simpan & indeks ulang" })).toBeNull();
  });

  it("explains unavailable content without an editor or reparse controls when no review exists", () => {
    renderDetail({
      detail: { contentState: "content_unavailable", markdown: null, reviewAvailable: false },
    });
    expect(screen.getByText(/Markdown tersimpan untuk item ini tidak tersedia/)).toBeVisible();
    expect(screen.getByText(/buat sumber baru/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Tinjau hasil parser" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Markdown Knowledge" })).toBeNull();
    expect(screen.queryByText("Parsing ulang")).toBeNull();
    expect(screen.queryByText("Reset ke hasil parser")).toBeNull();
  });

  it("warns before unload or internal navigation only while dirty", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderDetail();

    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Markdown Knowledge" }), " suntingan");
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    const anchor = document.createElement("a");
    anchor.href = "/workspace/acme/knowledge";
    document.body.appendChild(anchor);
    fireEvent.click(anchor);
    expect(confirmSpy).toHaveBeenCalledWith("Perubahan belum disimpan. Tinggalkan halaman?");
    expect(push).toHaveBeenCalledWith("/workspace/acme/knowledge");
    anchor.remove();
    confirmSpy.mockRestore();
  });

  it("does not warn for external links or downloads while dirty", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderDetail();
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Markdown Knowledge" }), " suntingan");

    const external = document.createElement("a");
    external.href = "https://lain.example/halaman";
    document.body.appendChild(external);
    fireEvent.click(external);
    expect(confirmSpy).not.toHaveBeenCalled();

    const download = document.createElement("a");
    download.href = "/workspace/acme/knowledge";
    download.download = "unduhan.md";
    document.body.appendChild(download);
    fireEvent.click(download);
    expect(confirmSpy).not.toHaveBeenCalled();

    external.remove();
    download.remove();
    confirmSpy.mockRestore();
  });

  it("merges status-only poll results without overwriting the local draft", async () => {
    vi.useFakeTimers();
    try {
      const statusAction = vi.fn().mockResolvedValue({
        ...statusSnapshot,
        sourceStatus: "processing",
        latestJob: { id: "job-3", status: "processing", progress: 45, error: null },
        latestRevision: {
          id: "rev-3",
          revisionNumber: 3,
          status: "processing",
          createdAt: "2026-08-01T00:00:00Z",
          supersededAt: null,
        },
      });
      renderDetail({
        detail: {
          status: "processing",
          latestJob: { id: "job-3", status: "processing", progress: 10, error: null },
          latestRevision: {
            id: "rev-3",
            revisionNumber: 3,
            status: "processing",
            createdAt: "2026-08-01T00:00:00Z",
            supersededAt: null,
          },
        },
        statusAction,
      });
      fireEvent.change(screen.getByRole("textbox", { name: "Markdown Knowledge" }), {
        target: { value: "# Draft lokal" },
      });
      expect(screen.getByText("Progres indeks: 10%")).toBeVisible();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(statusAction).toHaveBeenCalledWith("source-1");
      expect(screen.getByText("Progres indeks: 45%")).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Markdown Knowledge" })).toHaveValue(
        "# Draft lokal",
      );
      expect(screen.getByRole("textbox", { name: "Judul Knowledge" })).toHaveValue("Judul awal");
      expect(screen.getByText("Belum disimpan")).toBeVisible();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(statusAction).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(statusAction).toHaveBeenCalledTimes(3);
      expect(screen.getByRole("textbox", { name: "Markdown Knowledge" })).toHaveValue(
        "# Draft lokal",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["ready", "failed", "superseded"] as const)(
    "stops polling once the source reaches a terminal state (%s)",
    async (terminal) => {
      vi.useFakeTimers();
      try {
        const latestJob =
          terminal === "failed"
            ? {
                id: "job-3",
                status: "failed",
                progress: 0,
                error: { code: "INDEX_FAILED", message: "Boom" },
              }
            : terminal === "ready"
              ? { id: "job-3", status: "ready", progress: 100, error: null }
              : { id: "job-3", status: "superseded", progress: 0, error: null };
        const statusAction = vi.fn().mockResolvedValue({ ...statusSnapshot, latestJob });
        renderDetail({
          detail: {
            status: "processing",
            latestJob: { id: "job-3", status: "processing", progress: 10, error: null },
            latestRevision: {
              id: "rev-3",
              revisionNumber: 3,
              status: "processing",
              createdAt: "2026-08-01T00:00:00Z",
              supersededAt: null,
            },
          },
          statusAction,
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
        expect(statusAction).toHaveBeenCalledTimes(1);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(6_000);
        });
        expect(statusAction).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps the local draft on conflict and loads the latest server version", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    const saveAction = vi.fn(() => deferred.promise);
    const detailAction = vi.fn().mockResolvedValue({
      ...baseDetail,
      title: "Judul terbaru",
      markdown: "Konten dari server",
      editVersion: 6,
    });
    renderDetail({ saveAction, detailAction });
    const user = userEvent.setup();
    const markdown = screen.getByRole("textbox", { name: "Markdown Knowledge" });

    await user.clear(markdown);
    await user.type(markdown, "Draft lokal saya");
    await user.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    deferred.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 6,
      },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Konten berubah di sesi lain");
    expect(screen.getByDisplayValue("Draft lokal saya")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    expect(await screen.findByDisplayValue("Konten dari server")).toBeVisible();
    expect(screen.queryByText("Konten berubah di sesi lain")).toBeNull();
    expect(detailAction).toHaveBeenCalledWith("source-1");
  });

  it("overwrites only after explicit confirmation using the conflict edit version", async () => {
    const first = createDeferred<KnowledgeSaveResult>();
    const second = createDeferred<KnowledgeSaveResult>();
    const saves = [() => first.promise, () => second.promise];
    const saveAction = vi.fn(() => {
      const save = saves.shift();
      if (!save) throw new Error("Simpan tidak tersedia");
      return save();
    });
    renderDetail({ saveAction });
    const user = userEvent.setup();
    const markdown = screen.getByRole("textbox", { name: "Markdown Knowledge" });

    await user.clear(markdown);
    await user.type(markdown, "Versi saya");
    await user.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    first.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 5,
      },
    });

    await user.click(await screen.findByRole("button", { name: "Timpa dengan perubahan saya" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "Timpa dengan perubahan saya?" }),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Timpa sekarang" }));
    await waitFor(() => {
      expect(saveAction).toHaveBeenLastCalledWith({
        sourceId: "source-1",
        expectedEditVersion: 5,
        title: "Judul awal",
        markdown: "Versi saya",
      });
    });

    second.resolve({ revisionId: "rev-5", editVersion: 5, jobId: "job-5", status: "indexing" });
    expect(await screen.findByDisplayValue("Versi saya")).toBeVisible();
    expect(screen.queryByText("Konten berubah di sesi lain")).toBeNull();
    expect(screen.queryByText("Belum disimpan")).not.toBeInTheDocument();
  });

  it("requires a fresh confirmation for every subsequent conflict instead of auto-looping", async () => {
    const first = createDeferred<KnowledgeSaveResult>();
    const second = createDeferred<KnowledgeSaveResult>();
    const saves = [() => first.promise, () => second.promise];
    const saveAction = vi.fn(() => {
      const save = saves.shift();
      if (!save) throw new Error("Simpan tidak tersedia");
      return save();
    });
    renderDetail({ saveAction });
    const user = userEvent.setup();
    const markdown = screen.getByRole("textbox", { name: "Markdown Knowledge" });

    await user.type(markdown, " Versi saya");
    await user.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    first.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 5,
      },
    });

    await user.click(await screen.findByRole("button", { name: "Timpa dengan perubahan saya" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Timpa sekarang",
      }),
    );
    await waitFor(() => {
      expect(saveAction).toHaveBeenCalledTimes(2);
    });

    second.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 6,
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Konten berubah di sesi lain");
    expect(saveAction).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Timpa dengan perubahan saya" })).toBeInTheDocument();
    await waitFor(() => {
      expect(saveAction).toHaveBeenCalledTimes(2);
    });
  });

  it("confirms deletion in a separate danger-zone dialog from the save actions", async () => {
    const deleteAction = vi.fn().mockResolvedValue(undefined);
    renderDetail({ deleteAction });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Hapus item" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "Hapus item?" })).toBeInTheDocument();
    expect(within(dialog).getByText(/berhenti dipakai untuk pencarian/)).toBeInTheDocument();
    expect(within(dialog).queryByText("Simpan & indeks ulang")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Hapus item" }));
    await waitFor(() => {
      expect(deleteAction).toHaveBeenCalledWith("source-1");
    });
    await waitFor(() => {
      expect(push).toHaveBeenCalledWith("/workspace/acme/knowledge");
    });
  });
});
