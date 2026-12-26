import { useReducer, useRef } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  KnowledgeEditor,
  type KnowledgeEditorProps,
} from "@/components/knowledge/knowledge-editor";
import {
  captureKnowledgeSave,
  knowledgeEditorReducer,
  type KnowledgeEditorState,
} from "@/lib/knowledge/editor-state";
import type {
  KnowledgeJobSummary,
  KnowledgeRevisionSummary,
  KnowledgeSaveResult,
} from "@/lib/knowledge/types";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const revisionId = "rev-2";
const editVersion = 2;
const jobId = "job-2";

const indexingRevision: KnowledgeRevisionSummary = {
  id: "5f8f0e1e-8f0a-4a9c-9a5e-1234567890ab",
  revisionNumber: 3,
  status: "indexing",
  createdAt: "2026-08-01T00:00:00Z",
  supersededAt: null,
};

const readyRevision: KnowledgeRevisionSummary = {
  id: "6a9f0e1e-8f0a-4a9c-9a5e-1234567890ab",
  revisionNumber: 3,
  status: "ready",
  createdAt: "2026-08-01T00:00:00Z",
  supersededAt: null,
};

const failedJob: KnowledgeJobSummary = {
  id: jobId,
  status: "failed",
  progress: 0,
  error: { code: "INDEX_FAILED", message: "Boom" },
};

const defaultState: KnowledgeEditorState = {
  serverTitle: "Judul awal",
  serverMarkdown: "# Isi awal",
  serverEditVersion: 1,
  draftTitle: "Judul awal",
  draftMarkdown: "# Isi awal",
  saveState: "idle",
  conflictEditVersion: null,
  message: null,
};

type RenderEditorOptions = {
  onSave?: (() => Promise<KnowledgeSaveResult>) | undefined;
  latestJob?: KnowledgeJobSummary | null | undefined;
  latestRevision?: KnowledgeRevisionSummary | null | undefined;
  initial?: Partial<KnowledgeEditorState> | undefined;
  latestSnapshot?: { title: string; markdown: string; editVersion: number } | undefined;
};

function renderEditor(options: RenderEditorOptions = {}) {
  const defaultSave = (): Promise<KnowledgeSaveResult> =>
    Promise.resolve({ revisionId, editVersion, jobId, status: "indexing" });
  const {
    onSave = defaultSave,
    latestJob = null,
    latestRevision = null,
    initial = {},
    latestSnapshot = { title: "Judul terbaru", markdown: "# Terbaru", editVersion: 3 },
  } = options;

  function Harness() {
    const [state, dispatch] = useReducer(knowledgeEditorReducer, { ...defaultState, ...initial });
    const stateRef = useRef(state);
    stateRef.current = state;

    const runSave = async () => {
      dispatch({ type: "saveStarted" });
      const sent = captureKnowledgeSave(stateRef.current);
      try {
        const result = await onSave();
        if ("error" in result) {
          if (result.error.code === "VERSION_CONFLICT") {
            dispatch({
              type: "saveConflicted",
              currentEditVersion:
                result.error.currentEditVersion ?? stateRef.current.serverEditVersion,
              message: "Konten berubah di sesi lain",
            });
          } else {
            dispatch({ type: "saveFailed", message: result.error.message });
          }
        } else {
          dispatch({ type: "saveSucceeded", sent, result });
        }
      } catch (error) {
        dispatch({
          type: "saveFailed",
          message: error instanceof Error ? error.message : "Gagal menyimpan.",
        });
      }
    };

    const editorProps: KnowledgeEditorProps = {
      state,
      latestJob,
      latestRevision,
      onTitleChange: (value) => {
        dispatch({ type: "draftTitleChanged", value });
      },
      onMarkdownChange: (value) => {
        dispatch({ type: "draftMarkdownChanged", value });
      },
      onReset: () => {
        dispatch({ type: "reset" });
      },
      onSave: () => {
        void runSave();
      },
      onLoadLatest: () => {
        dispatch({ type: "loadLatest", ...latestSnapshot });
      },
      onOverwrite: () => {
        void runSave();
      },
    };

    return <KnowledgeEditor {...editorProps} />;
  }

  render(<Harness />);
}

describe("KnowledgeEditor", () => {
  it("renders the initial title and markdown", () => {
    renderEditor();
    expect(screen.getByLabelText("Judul Knowledge")).toHaveValue("Judul awal");
    expect(screen.getByLabelText("Markdown Knowledge")).toHaveValue("# Isi awal");
  });

  it("renders the exact Batalkan perubahan and Simpan & indeks ulang labels", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: "Batalkan perubahan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeInTheDocument();
  });

  it("keeps fields editable and preserves typing while save resolves", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");

    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Konten terkirim");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    expect(screen.getByRole("button", { name: "Menyimpan..." })).toBeDisabled();
    expect(markdown).toBeEnabled();

    await userEvent.type(markdown, " dan ketikan baru");
    deferred.resolve({ revisionId, editVersion, jobId, status: "indexing" });
    expect(await screen.findByDisplayValue("Konten terkirim dan ketikan baru")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeEnabled();
    });
    expect(screen.getByText("Belum disimpan")).toBeVisible();
  });

  it("clears dirty after a successful save when no post-request edit occurred", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");

    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Konten final");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    deferred.resolve({ revisionId, editVersion, jobId, status: "indexing" });
    expect(await screen.findByDisplayValue("Konten final")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeDisabled();
    });
    expect(screen.queryByText("Belum disimpan")).not.toBeInTheDocument();
  });

  it("supports keyboard navigation between the Editor Markdown and Pratinjau tabs", async () => {
    const user = userEvent.setup();
    renderEditor();
    const editorTab = screen.getByRole("tab", { name: "Editor Markdown" });
    const previewTab = screen.getByRole("tab", { name: "Pratinjau" });

    await user.click(editorTab);
    expect(editorTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Markdown Knowledge")).toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    expect(previewTab).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(previewTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Isi awal" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Markdown Knowledge")).not.toBeInTheDocument();

    await user.keyboard("{ArrowLeft}");
    expect(editorTab).toHaveFocus();
    await user.keyboard(" ");
    expect(editorTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Markdown Knowledge")).toBeInTheDocument();
  });

  it("renders the deferred markdown in the Pratinjau tab", async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("tab", { name: "Pratinjau" }));
    expect(screen.getByRole("heading", { name: "Isi awal" })).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Editor Markdown" }));
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await user.clear(markdown);
    await user.type(markdown, "# Judul Pratinjau\n\nTeks pratinjau");
    await user.click(screen.getByRole("tab", { name: "Pratinjau" }));
    expect(await screen.findByRole("heading", { name: "Judul Pratinjau" })).toBeVisible();
    expect(screen.getByText("Teks pratinjau")).toBeVisible();
  });

  it("announces title validation errors through aria-describedby", async () => {
    const user = userEvent.setup();
    renderEditor();
    const title = screen.getByLabelText("Judul Knowledge");
    await user.clear(title);
    expect(title).toHaveAccessibleDescription("Judul harus 2–200 karakter.");
    expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeDisabled();
  });

  it("announces markdown validation errors through aria-describedby", async () => {
    const user = userEvent.setup();
    renderEditor();
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await user.clear(markdown);
    expect(markdown).toHaveAccessibleDescription("Markdown tidak boleh kosong.");
  });

  it("blocks markdown larger than 20 MiB through aria-describedby", () => {
    renderEditor();
    const markdown = screen.getByLabelText("Markdown Knowledge");
    fireEvent.change(markdown, { target: { value: "a".repeat(20 * 1024 * 1024 + 1) } });
    expect(markdown).toHaveAccessibleDescription("Markdown maksimal 20 MiB.");
    expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeDisabled();
  });

  it("announces saving progress through role=status", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Konten baru");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    expect(screen.getByRole("status")).toHaveTextContent("Menyimpan...");
    deferred.resolve({ revisionId, editVersion, jobId, status: "indexing" });
    await waitFor(() => {
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
  });

  it("announces the indexing progress with the revision number through role=status", () =>
    Promise.resolve().then(() => {
      renderEditor({ latestRevision: indexingRevision });
      expect(screen.getByRole("status")).toHaveTextContent("Mengindeks versi 3");
      expect(screen.getByRole("status")).not.toHaveTextContent(
        "5f8f0e1e-8f0a-4a9c-9a5e-1234567890ab",
      );
      return;
    }));

  it("shows Siap when the latest revision is ready", () => {
    renderEditor({ latestRevision: readyRevision });
    expect(screen.getByRole("status")).toHaveTextContent("Siap");
  });

  it("announces save errors through role=alert", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Konten gagal");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    deferred.resolve({ error: { code: "STORAGE", message: "Penyimpanan tidak tersedia." } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Penyimpanan tidak tersedia.");
  });

  it("resets the draft to the current server baseline", async () => {
    const user = userEvent.setup();
    renderEditor();
    const title = screen.getByLabelText("Judul Knowledge");
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await user.clear(title);
    await user.type(title, "Judul baru");
    await user.clear(markdown);
    await user.type(markdown, "# Konten baru");
    expect(screen.getByText("Belum disimpan")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Batalkan perubahan" }));
    expect(screen.getByLabelText("Judul Knowledge")).toHaveValue("Judul awal");
    expect(screen.getByLabelText("Markdown Knowledge")).toHaveValue("# Isi awal");
    expect(screen.queryByText("Belum disimpan")).not.toBeInTheDocument();
  });

  it("enables an unchanged save when the latest index job failed", () => {
    renderEditor({ latestJob: failedJob });
    expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Gagal indeks — simpan lagi untuk mencoba kembali",
    );
  });

  it("keeps fields enabled while an index job is running", () => {
    renderEditor({ latestRevision: indexingRevision });
    expect(screen.getByLabelText("Judul Knowledge")).toBeEnabled();
    expect(screen.getByLabelText("Markdown Knowledge")).toBeEnabled();
  });

  it("keeps the local draft and renders conflict recovery actions", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Draft lokal saya");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    deferred.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 2,
      },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Konten berubah di sesi lain");
    expect(screen.getByDisplayValue("Draft lokal saya")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Muat versi terbaru" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Timpa dengan perubahan saya" })).toBeInTheDocument();
  });

  it("loads the latest server version after choosing Muat versi terbaru", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    const user = userEvent.setup();
    renderEditor({
      onSave: () => deferred.promise,
      latestSnapshot: { title: "Judul terbaru", markdown: "# Terbaru", editVersion: 3 },
    });
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await user.clear(markdown);
    await user.type(markdown, "Draft lokal");
    await user.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    deferred.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 3,
      },
    });
    await user.click(await screen.findByRole("button", { name: "Muat versi terbaru" }));

    expect(screen.getByLabelText("Judul Knowledge")).toHaveValue("Judul terbaru");
    expect(screen.getByLabelText("Markdown Knowledge")).toHaveValue("# Terbaru");
    expect(screen.queryByRole("button", { name: "Muat versi terbaru" })).not.toBeInTheDocument();
    expect(screen.queryByText("Belum disimpan")).not.toBeInTheDocument();
  });

  it("overwrites the latest server version after choosing Timpa dengan perubahan saya", async () => {
    const first = createDeferred<KnowledgeSaveResult>();
    const second = createDeferred<KnowledgeSaveResult>();
    const user = userEvent.setup();
    const saves = [() => first.promise, () => second.promise];
    renderEditor({
      onSave: () => {
        const save = saves.shift();
        if (!save) throw new Error("Simpan tidak tersedia");
        return save();
      },
    });
    const markdown = screen.getByLabelText("Markdown Knowledge");
    await user.clear(markdown);
    await user.type(markdown, "Versi saya");
    await user.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    first.resolve({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 2,
      },
    });
    await user.click(await screen.findByRole("button", { name: "Timpa dengan perubahan saya" }));
    expect(screen.getByRole("button", { name: "Menyimpan..." })).toBeDisabled();

    second.resolve({ revisionId: "rev-3", editVersion: 3, jobId: "job-3", status: "indexing" });
    expect(await screen.findByDisplayValue("Versi saya")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Simpan & indeks ulang" })).toBeDisabled();
    });
    expect(screen.queryByText("Belum disimpan")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Timpa dengan perubahan saya" }),
    ).not.toBeInTheDocument();
  });
});
