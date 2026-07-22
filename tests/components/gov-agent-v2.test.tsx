import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Message } from "@/components/gov-agent/message";
import { Prompt } from "@/components/gov-agent/prompt";
import { GovAgentDialog } from "@/components/gov-agent/dialog";
import type { CitizenTurnResult, PromptUnion } from "@/lib/runtime/types";

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) => (
    <img alt={alt} {...props} />
  ),
}));

function makeTurn(overrides: Partial<CitizenTurnResult> = {}): CitizenTurnResult {
  return {
    revision: 1,
    state: "discovering",
    agent: { id: "agent-1", name: "Gov-Agent", institutionId: "inst-1", institutionName: "Kabupaten Bojonegoro" },
    skill: { id: "skill-1", name: "Informasi Umum" },
    message: "Ini adalah jawaban dari Gov-Agent.",
    citations: [],
    prompt: null,
    caseReference: null,
    error: null,
    ...overrides,
  };
}

describe("Message component", () => {
  it("renders message text", () => {
    render(<Message turn={makeTurn()} />);
    expect(screen.getByText("Ini adalah jawaban dari Gov-Agent.")).toBeInTheDocument();
  });

  it("renders agent and skill names", () => {
    render(<Message turn={makeTurn()} />);
    expect(screen.getByText("Gov-Agent (Kabupaten Bojonegoro)")).toBeInTheDocument();
    expect(screen.getByText("Informasi Umum")).toBeInTheDocument();
  });

  it("renders citations as numbered list", () => {
    render(
      <Message
        turn={makeTurn({
          citations: [
            { sourceId: "src-1", title: "UU Pelayanan Publik", location: { pasal: 5 } },
            { sourceId: "src-2", title: "Peraturan Bupati No. 12/2023", location: { halaman: 3 } },
          ],
        })}
      />,
    );
    const citations = screen.getByTestId("message-citations");
    expect(citations).toBeInTheDocument();
    expect(screen.getByText("UU Pelayanan Publik")).toBeInTheDocument();
    expect(screen.getByText("Peraturan Bupati No. 12/2023")).toBeInTheDocument();
  });

  it("renders error state when error is present", () => {
    render(
      <Message
        turn={makeTurn({
          message: "",
          error: { code: "SERVICE_DOWN", message: "Layanan sedang tidak tersedia.", retryable: true },
        })}
      />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Layanan sedang tidak tersedia.")).toBeInTheDocument();
    expect(screen.getByText(/Kode: SERVICE_DOWN/)).toBeInTheDocument();
  });
});

describe("Prompt component", () => {
  const noop = vi.fn();

  it("renders clarification prompt with text input", () => {
    const prompt: PromptUnion = { type: "clarification", question: "Apa yang ingin Anda ketahui?" };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Apa yang ingin Anda ketahui?")).toBeInTheDocument();
    expect(screen.getByTestId("clarification-input")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kirim jawaban" })).toBeDisabled();
  });

  it("renders field prompt with input and submit button", () => {
    const prompt: PromptUnion = { type: "field", key: "nama", label: "Nama Lengkap", fieldType: "text", required: true };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Nama Lengkap")).toBeInTheDocument();
    expect(screen.getByTestId("field-input")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kirim" })).toBeDisabled();
  });

  it("renders review prompt with field list and accept button", () => {
    const prompt: PromptUnion = {
      type: "review",
      fields: [
        { key: "nama", label: "Nama", displayValue: "Budi" },
        { key: "nik", label: "NIK", displayValue: "********" },
      ],
    };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Budi")).toBeInTheDocument();
    expect(screen.getByText("********")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terima data" })).toBeInTheDocument();
  });

  it("renders confirmation prompt with confirm/cancel buttons", () => {
    const prompt: PromptUnion = { type: "confirmation", confirmationId: "conf-1", summary: "Apakah Anda yakin ingin mengajukan permohonan?" };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Apakah Anda yakin ingin mengajukan permohonan?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Konfirmasi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Batalkan" })).toBeInTheDocument();
  });

  it("renders consent prompt with accept/decline buttons", () => {
    const prompt: PromptUnion = { type: "consent", consentId: "cons-1", purpose: "Kami akan menggunakan data Anda untuk verifikasi.", fields: ["NIK", "Nama"] };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Kami akan menggunakan data Anda untuk verifikasi.")).toBeInTheDocument();
    expect(screen.getByText("NIK")).toBeInTheDocument();
    expect(screen.getByText("Nama")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Setuju" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeInTheDocument();
  });

  it("renders handoff prompt with proceed button", () => {
    const prompt: PromptUnion = { type: "handoff", reason: "Permohonan Anda memerlukan verifikasi manual oleh petugas." };
    render(<Prompt prompt={prompt} onSubmitField={noop} onSubmitText={noop} onAcceptReview={noop} onEditReview={noop} onConfirm={noop} onConsent={noop} onHandoffProceed={noop} />);
    expect(screen.getByText("Permohonan Anda memerlukan verifikasi manual oleh petugas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lanjutkan" })).toBeInTheDocument();
  });
});

describe("GovAgentDialog component", () => {
  const noop = vi.fn();

  it("renders welcome screen when there are no turns", () => {
    render(
      <GovAgentDialog
        pairs={[]}
        isTyping={false}
        prompt={null}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={noop}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Gov-Agent", { selector: "h2" })).toBeInTheDocument();
    expect(screen.getByText(/asisten layanan publik/)).toBeInTheDocument();
    expect(screen.getByText(/Coba tanyakan tentang/)).toBeInTheDocument();
  });

  it("renders user message and assistant message after a turn", () => {
    const pairs = [
      { userText: "Apa itu KTP?", turn: makeTurn() },
    ];
    render(
      <GovAgentDialog
        pairs={pairs}
        isTyping={false}
        prompt={null}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={noop}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Apa itu KTP?")).toBeInTheDocument();
    expect(screen.getByText("Ini adalah jawaban dari Gov-Agent.")).toBeInTheDocument();
  });

  it("renders citations in a turn", () => {
    const pairs = [
      {
        userText: "Cek bansos",
        turn: makeTurn({
          citations: [
            { sourceId: "src-1", title: "Sumber Data", location: { page: 1 } },
          ],
        }),
      },
    ];
    render(
      <GovAgentDialog
        pairs={pairs}
        isTyping={false}
        prompt={null}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={noop}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Sumber Data")).toBeInTheDocument();
  });

  it("renders field prompt with input and submit button", () => {
    const prompt: PromptUnion = { type: "field", key: "alamat", label: "Alamat", fieldType: "text", required: true };
    const pairs = [
      {
        userText: "Isi data",
        turn: makeTurn({ prompt, state: "collecting" }),
      },
    ];
    render(
      <GovAgentDialog
        pairs={pairs}
        isTyping={false}
        prompt={prompt}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={noop}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Alamat")).toBeInTheDocument();
    expect(screen.getByTestId("field-input")).toBeInTheDocument();
  });

  it("renders error state with retry button", () => {
    const pairs = [
      {
        userText: "Tes",
        turn: makeTurn({
          message: "",
          error: { code: "ERROR", message: "Terjadi kesalahan.", retryable: true },
        }),
      },
    ];
    const onRetry = vi.fn();
    render(
      <GovAgentDialog
        pairs={pairs}
        isTyping={false}
        prompt={null}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={onRetry}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Terjadi kesalahan.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Coba lagi" })).toBeInTheDocument();
  });

  it("shows typing indicator when isTyping is true", () => {
    render(
      <GovAgentDialog
        pairs={[]}
        isTyping={true}
        prompt={null}
        onClose={noop}
        onSend={noop}
        onSubmitField={noop}
        onSubmitText={noop}
        onAcceptReview={noop}
        onEditReview={noop}
        onConfirm={noop}
        onConsent={noop}
        onHandoffProceed={noop}
        onRetry={noop}
        pendingUserText={null}
      />,
    );
    expect(screen.getByText("Gov-Agent sedang menyiapkan jawaban…")).toBeInTheDocument();
  });
});
