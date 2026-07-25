import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Message } from "@/components/gov-agent/message";
import { Prompt } from "@/components/gov-agent/prompt";
import { GovAgentDialog } from "@/components/gov-agent/dialog";
import type { ConversationView, PromptDescriptor } from "@/lib/gov-agent/contracts";
import type { GovAgentClientState } from "@/components/gov-agent/reducer";

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) => (
    <img alt={alt} {...props} />
  ),
}));

function makeState(
  overrides: Partial<GovAgentClientState> = {},
): GovAgentClientState {
  return {
    conversation: null,
    draftAssistant: null,
    toolStatuses: {},
    status: "idle",
    error: null,
    lastPendingTurn: null,
    attachments: [],
    ...overrides,
  };
}

function makeConversation(
  overrides: Partial<ConversationView> = {},
): ConversationView {
  return {
    conversationId: "conv-1",
    version: 0,
    state: "routing",
    messages: [],
    prompt: null,
    ...overrides,
  };
}

describe("Message component", () => {
  it("renders message text", () => {
    render(
      <Message
        message={{
          id: "msg-1",
          role: "assistant",
          content: "Ini adalah jawaban dari Gov-Agent.",
          status: "committed",
          citations: [],
        }}
        error={null}
      />,
    );
    expect(screen.getByText("Ini adalah jawaban dari Gov-Agent.")).toBeInTheDocument();
  });

  it("renders citations as numbered list", () => {
    render(
      <Message
        message={{
          id: "msg-2",
          role: "assistant",
          content: "Jawaban dengan sumber.",
          status: "committed",
          citations: [
            { sourceId: "src-1", title: "UU Pelayanan Publik", location: { pasal: 5 } },
            { sourceId: "src-2", title: "Peraturan Bupati No. 12/2023", location: { halaman: 3 } },
          ],
        }}
        error={null}
      />,
    );
    const citations = screen.getByTestId("message-citations");
    expect(citations).toBeInTheDocument();
    expect(screen.getByText("UU Pelayanan Publik")).toBeInTheDocument();
    expect(screen.getByText("Peraturan Bupati No. 12/2023")).toBeInTheDocument();
  });

  it("renders friendly error message instead of raw code", () => {
    render(
      <Message
        message={{
          id: "msg-3",
          role: "assistant",
          content: "",
          status: "failed",
          citations: [],
        }}
        error={{ code: "STREAM_ERROR", retryable: true }}
      />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Koneksi terputus sebelum jawaban selesai. Silakan coba lagi.")).toBeInTheDocument();
    expect(screen.queryByText("STREAM_ERROR")).not.toBeInTheDocument();
    expect(screen.queryByText(/Kode:/)).not.toBeInTheDocument();
  });

  it("renders retry button for retryable errors", () => {
    const onRetry = vi.fn();
    render(
      <Message
        message={{
          id: "msg-3",
          role: "assistant",
          content: "",
          status: "failed",
          citations: [],
        }}
        error={{ code: "STREAM_ERROR", retryable: true }}
        onRetry={onRetry}
      />,
    );
    const retryButton = screen.getByRole("button", { name: "Coba Lagi" });
    expect(retryButton).toBeInTheDocument();
    retryButton.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("does not render retry button for non-retryable errors", () => {
    render(
      <Message
        message={{
          id: "msg-3",
          role: "assistant",
          content: "",
          status: "failed",
          citations: [],
        }}
        error={{ code: "MUTATION_UNKNOWN", retryable: false }}
      />,
    );
    expect(screen.queryByRole("button", { name: "Coba Lagi" })).not.toBeInTheDocument();
  });
});

describe("Prompt component", () => {
  const noop = vi.fn();

  it("renders field prompt with input and submit button", () => {
    const prompt: PromptDescriptor = {
      kind: "field",
      fieldKey: "nama",
      label: "Nama Lengkap",
      fieldType: "text",
      required: true,
      options: [],
    };
    render(
      <Prompt
        prompt={prompt}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Nama Lengkap")).toBeInTheDocument();
    expect(screen.getByTestId("field-input")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kirim" })).toBeDisabled();
  });

  it("renders review prompt with field list and accept button", () => {
    const prompt: PromptDescriptor = {
      kind: "review",
      operation: "register:complaint",
      reviewVersion: 1,
      fields: [
        { fieldKey: "nama", label: "Nama", maskedValue: "Budi" },
        { fieldKey: "nik", label: "NIK", maskedValue: "********" },
      ],
    };
    render(
      <Prompt
        prompt={prompt}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Budi")).toBeInTheDocument();
    expect(screen.getByText("********")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terima data" })).toBeInTheDocument();
  });

  it("renders confirmation prompt with confirm/cancel buttons", () => {
    const prompt: PromptDescriptor = {
      kind: "confirmation",
      confirmationId: "conf-1",
      operation: "register:complaint",
      reviewVersion: 1,
      summary: "Apakah Anda yakin ingin mengajukan permohonan?",
    };
    render(
      <Prompt
        prompt={prompt}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Apakah Anda yakin ingin mengajukan permohonan?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Konfirmasi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Batalkan" })).toBeInTheDocument();
  });

  it("renders consent prompt with accept/decline buttons", () => {
    const prompt: PromptDescriptor = {
      kind: "consent",
      consentId: "cons-1",
      purpose: "Kami akan menggunakan data Anda untuk verifikasi.",
      fields: ["NIK", "Nama"],
    };
    render(
      <Prompt
        prompt={prompt}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Kami akan menggunakan data Anda untuk verifikasi.")).toBeInTheDocument();
    expect(screen.getByText("NIK")).toBeInTheDocument();
    expect(screen.getByText("Nama")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Setuju" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeInTheDocument();
  });

  it("renders handoff prompt with proceed button", () => {
    const prompt: PromptDescriptor = {
      kind: "handoff",
      reason: "Permohonan Anda memerlukan verifikasi manual oleh petugas.",
    };
    render(
      <Prompt
        prompt={prompt}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Permohonan Anda memerlukan verifikasi manual oleh petugas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lanjutkan" })).toBeInTheDocument();
  });
});

describe("GovAgentDialog component", () => {
  const noop = vi.fn();

  it("renders welcome screen when there are no messages", () => {
    render(
      <GovAgentDialog
        state={makeState()}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Gov-Agent", { selector: "h2" })).toBeInTheDocument();
    expect(screen.getByText(/asisten layanan publik/)).toBeInTheDocument();
    expect(screen.getByText(/Coba tanyakan tentang/)).toBeInTheDocument();
  });

  it("renders user message and assistant message", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Apa itu KTP?", status: "committed", citations: [] },
              { id: "a-1", role: "assistant", content: "Ini adalah jawaban dari Gov-Agent.", status: "committed", citations: [] },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Apa itu KTP?")).toBeInTheDocument();
    expect(screen.getByText("Ini adalah jawaban dari Gov-Agent.")).toBeInTheDocument();
  });

  it("renders citations in a message", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Cek bansos", status: "committed", citations: [] },
              {
                id: "a-1",
                role: "assistant",
                content: "Hasil pengecekan.",
                status: "committed",
                citations: [{ sourceId: "src-1", title: "Sumber Data", location: { page: 1 } }],
              },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Sumber Data")).toBeInTheDocument();
  });

  it("renders field prompt with input and submit button", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Isi data", status: "committed", citations: [] },
            ],
            prompt: {
              kind: "field",
              fieldKey: "alamat",
              label: "Alamat",
              fieldType: "text",
              required: true,
              options: [],
            },
          }),
        })}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Alamat")).toBeInTheDocument();
    expect(screen.getByTestId("field-input")).toBeInTheDocument();
  });

  it("renders error state with friendly message", () => {
    render(
      <GovAgentDialog
        state={makeState({
          status: "error",
          error: { code: "STREAM_ERROR", retryable: true },
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Tes", status: "committed", citations: [] },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Koneksi terputus sebelum jawaban selesai. Silakan coba lagi.")).toBeInTheDocument();
    expect(screen.queryByText("STREAM_ERROR")).not.toBeInTheDocument();
  });

  it("shows typing indicator when streaming", () => {
    render(
      <GovAgentDialog
        state={makeState({
          status: "streaming",
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Halo", status: "committed", citations: [] },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
      />,
    );
    expect(screen.getByText("Gov-Agent sedang menyiapkan jawaban…")).toBeInTheDocument();
  });
});
