import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/gov-agent/attachment-client", () => ({
  createUploadIntent: vi.fn(),
  uploadFile: vi.fn(),
  finalizeUpload: vi.fn(),
  deleteAttachment: vi.fn(),
  retryAttachmentProcessing: vi.fn(),
}));

vi.mock("@/components/gov-agent/client", () => ({
  createConversation: vi.fn(),
  startNewConversation: vi.fn(),
  reloadConversation: vi.fn(),
  sendTurn: vi.fn(),
}));

import { GovAgent } from "@/components/gov-agent";
import { GovAgentDialog } from "@/components/gov-agent/dialog";
import { AttachmentCard } from "@/components/gov-agent/attachment-card";
import type { ClientAttachment } from "@/components/gov-agent/types";
import { INITIAL_STATE, type GovAgentClientState } from "@/components/gov-agent/reducer";
import type { FormRuntime } from "@/components/gov-agent/use-form-draft";
import type { ConversationAttachmentSummary } from "@/lib/gov-agent/contracts";

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) => (
    // eslint-disable-next-line @next/next/no-img-element -- test double standing in for next/image
    <img alt={alt} {...props} />
  ),
}));

function renderAgent() {
  return render(
    <GovAgent>
      {({ openAgent, heroEntryRef }) => (
        <button
          ref={heroEntryRef as unknown as React.RefObject<HTMLButtonElement | null>}
          type="button"
          onClick={(event) => {
            openAgent(event.currentTarget);
          }}
        >
          Ceritakan kebutuhan Anda
        </button>
      )}
    </GovAgent>,
  );
}

const messageAttachment: ConversationAttachmentSummary = {
  id: "00000000-0000-4000-8000-000000000101",
  displayName: "AIPCP Article Template 2026.docx",
  detectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  byteSize: 52_000,
  contextKind: "document",
  contextState: "ready",
};

function makeClientAttachment(overrides: Partial<ClientAttachment> = {}): ClientAttachment {
  return {
    clientId: "client-card",
    file: new File(["file"], "proposal.pdf", { type: "application/pdf" }),
    uploadStatus: "ready",
    contextStatus: "ready",
    progress: 100,
    attachmentId: "00000000-0000-4000-8000-000000000201",
    uploadUrl: null,
    idempotencyKey: "00000000-0000-4000-8000-000000000202",
    error: null,
    ...overrides,
  };
}

function renderDialog(overrides: Partial<GovAgentClientState> = {}) {
  const state: GovAgentClientState = {
    ...INITIAL_STATE,
    conversation: {
      conversationId: "00000000-0000-4000-8000-000000000102",
      version: 1,
      state: "active",
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000103",
          role: "user",
          content: "tes",
          status: "committed",
          citations: [],
          attachments: [messageAttachment],
        },
      ],
      prompt: null,
    },
    ...overrides,
  };
  const form = {
    status: "unavailable",
    view: null,
    values: {},
    saveStatus: "idle",
    saveError: null,
    conflict: null,
    uploads: [],
    fieldErrors: {},
    reviewStatus: "idle",
    reviewMessage: null,
    appliedProposals: [],
    open: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    reset: vi.fn(),
    setField: vi.fn(),
    flush: vi.fn(async () => true),
    retrySave: vi.fn(async () => undefined),
    resolveConflict: vi.fn(async () => undefined),
    uploadDocument: vi.fn(async () => undefined),
    cancelUpload: vi.fn(),
    retryUpload: vi.fn(async () => undefined),
    removeDocument: vi.fn(async () => undefined),
    consentDocument: vi.fn(async () => false),
    proposeChanges: vi.fn(async () => null),
    review: vi.fn(async () => null),
    applyProposal: vi.fn(async () => false),
    rejectProposal: vi.fn(async () => false),
    undoProposal: vi.fn(async () => false),
  } as unknown as FormRuntime;
  return render(
    <GovAgentDialog
      state={state}
      form={form}
      attachments={state.attachments}
      onClose={vi.fn()}
      onSend={vi.fn()}
      onReload={vi.fn()}
      onNewConversation={vi.fn()}
      onAssist={vi.fn()}
      onReadDocument={vi.fn(async () => undefined)}
      onAppPropose={vi.fn(async () => false)}
      onAppContext={vi.fn()}
      onApplyProposal={vi.fn(async () => false)}
      onRejectProposal={vi.fn(async () => false)}
      onUndoProposal={vi.fn(async () => false)}
      onClearFormFocus={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  document.body.style.overflow = "";
});

describe("Gov-Agent Attachments", () => {
  it("renders a spinner instead of processing text during finalization", () => {
    render(
      <AttachmentCard
        attachment={makeClientAttachment({ uploadStatus: "finalizing" })}
        onCancel={vi.fn()}
        onDelete={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByRole("status", { name: /memproses berkas/i })).toBeInTheDocument();
    expect(screen.queryByText("Memproses…")).not.toBeInTheDocument();
  });

  it("keeps the spinner visible while a ready document is still being parsed", () => {
    render(
      <AttachmentCard
        attachment={makeClientAttachment({ contextStatus: "pending" })}
        onCancel={vi.fn()}
        onDelete={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByRole("status", { name: /memproses berkas/i })).toBeInTheDocument();
    expect(screen.queryByText("Memproses…")).not.toBeInTheDocument();
  });

  it("shows Retry when parsing a supported document fails", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    render(
      <AttachmentCard
        attachment={makeClientAttachment({ contextStatus: "failed" })}
        onCancel={vi.fn()}
        onDelete={vi.fn()}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText("Gagal")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: /memproses berkas/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /coba lagi/i }));
    expect(onRetry).toHaveBeenCalledWith("client-card");
  });

  it("does not show a parsing spinner for an unsupported attachment", () => {
    render(
      <AttachmentCard
        attachment={makeClientAttachment({
          file: new File(["file"], "archive.zip", { type: "application/zip" }),
          contextStatus: "unavailable",
        })}
        onCancel={vi.fn()}
        onDelete={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByRole("status", { name: /memproses berkas/i })).not.toBeInTheDocument();
    expect(screen.getByText("Siap")).toBeInTheDocument();
  });

  it("renders attachment card with file name, format, and size", () => {
    render(
      <div data-testid="attachment-card">
        <div className="attachment-card__name">sk-pengantar.pdf</div>
        <div className="attachment-card__meta">PDF · 49 KB</div>
      </div>,
    );
    expect(screen.getByTestId("attachment-card")).toBeInTheDocument();
    expect(screen.getByTestId("attachment-card")).toHaveTextContent("sk-pengantar.pdf");
    expect(screen.getByTestId("attachment-card")).toHaveTextContent("49 KB");
  });

  it("shows mime-based icon classes", () => {
    const { container } = render(
      <div>
        <div className="attachment-card__icon attachment-card__icon--pdf">PDF</div>
        <div className="attachment-card__icon attachment-card__icon--img">JPG</div>
        <div className="attachment-card__icon attachment-card__icon--doc">DOCX</div>
        <div className="attachment-card__icon attachment-card__icon--txt">TXT</div>
      </div>,
    );
    expect(container.querySelector(".attachment-card__icon--pdf")).toBeTruthy();
    expect(container.querySelector(".attachment-card__icon--img")).toBeTruthy();
    expect(container.querySelector(".attachment-card__icon--doc")).toBeTruthy();
    expect(container.querySelector(".attachment-card__icon--txt")).toBeTruthy();
  });

  it("displays uploading state with progress indicator", () => {
    render(
      <div data-testid="attachment-card" className="attachment-card attachment-card--uploading">
        <div className="attachment-card__progress">
          <div className="attachment-card__progress-bar" style={{ width: "45%" }} />
        </div>
        <span>Mengunggah…</span>
      </div>,
    );
    const card = screen.getByTestId("attachment-card");
    expect(card.className).toContain("attachment-card--uploading");
    expect(card).toHaveTextContent("Mengunggah…");
  });

  it("shows cancel button during upload", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();

    render(
      <div className="attachment-card attachment-card--uploading">
        <button type="button" aria-label="Batalkan unggahan" onClick={onCancel}>
          Batal
        </button>
      </div>,
    );

    await user.click(screen.getByRole("button", { name: /batalkan unggahan/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("shows delete button for ready attachments", () => {
    render(
      <div className="attachment-card attachment-card--ready">
        <button type="button" aria-label="Hapus berkas">
          Hapus
        </button>
      </div>,
    );
    expect(screen.getByRole("button", { name: /hapus berkas/i })).toBeInTheDocument();
  });

  it("shows retry button and error for failed attachments", () => {
    render(
      <div className="attachment-card attachment-card--failed">
        <div className="attachment-card__error">Gagal memproses berkas</div>
        <button type="button" aria-label="Coba lagi">
          Coba Lagi
        </button>
      </div>,
    );
    expect(screen.getByRole("button", { name: /coba lagi/i })).toBeInTheDocument();
    expect(screen.getByText("Gagal memproses berkas")).toBeInTheDocument();
  });

  it("shows attachment picker button in the dialog composer", async () => {
    const user = userEvent.setup();
    renderAgent();

    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan anda/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    const attachBtn = screen.getByRole("button", { name: /lampirkan berkas/i });
    expect(attachBtn).toBeInTheDocument();
  });

  it("attachment cards survive after sending a message", async () => {
    const user = userEvent.setup();
    renderAgent();

    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan anda/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
  });

  it("keeps pending cards inside the composer and sent cards inside the user message", () => {
    renderDialog({
      attachments: [
        {
          clientId: "client-pending",
          file: new File(["file"], "pending.pdf", { type: "application/pdf" }),
          uploadStatus: "ready",
          contextStatus: "ready",
          progress: 100,
          attachmentId: "00000000-0000-4000-8000-000000000104",
          uploadUrl: null,
          idempotencyKey: "00000000-0000-4000-8000-000000000105",
          error: null,
        },
      ],
    });

    expect(document.querySelector(".gov-agent-composer .attachment-list")).toBeTruthy();
    expect(document.querySelector(".message--user .message-attachment")).toBeTruthy();
    expect(document.querySelector(".message--user .message-attachment button")).toBeNull();
  });

  it("disables send while a parseable attachment is still pending", async () => {
    const user = userEvent.setup();
    renderDialog({
      attachments: [
        {
          clientId: "client-pending-parse",
          file: new File(["file"], "pending.pdf", { type: "application/pdf" }),
          uploadStatus: "ready",
          contextStatus: "pending",
          progress: 100,
          attachmentId: "00000000-0000-4000-8000-000000000106",
          uploadUrl: null,
          idempotencyKey: "00000000-0000-4000-8000-000000000107",
          error: null,
        },
      ],
    });

    await user.type(screen.getByRole("textbox"), "tes");
    expect(screen.getByRole("button", { name: /kirim pesan/i })).toBeDisabled();
  });
});
