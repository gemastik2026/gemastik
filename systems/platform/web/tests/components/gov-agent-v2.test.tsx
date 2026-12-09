import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Message } from "@/components/gov-agent/message";
import { GovAgentDialog } from "@/components/gov-agent/dialog";
import { SERVICE_TOPICS } from "@/lib/gov-agent-topics";
import type { ConversationView } from "@/lib/gov-agent/contracts";
import type { GovAgentClientState } from "@/components/gov-agent/reducer";

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) => (
    // eslint-disable-next-line @next/next/no-img-element -- test double standing in for next/image
    <img alt={alt} {...props} />
  ),
}));

function makeState(overrides: Partial<GovAgentClientState> = {}): GovAgentClientState {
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

function makeConversation(overrides: Partial<ConversationView> = {}): ConversationView {
  return {
    conversationId: "conv-1",
    version: 0,
    state: "active",
    messages: [],
    prompt: null,
    ...overrides,
  };
}

describe("Message component", () => {
  it("hides the model reference snippet while rendering Markdown safely", () => {
    render(
      <Message
        message={{
          id: "msg-1",
          role: "assistant",
          content:
            "**GEMASTIK** adalah kompetisi.\n\n### References\n\n- [1] gemastik.pdf\n\n<script>alert('xss')</script>",
          status: "committed",
          citations: [],
        }}
        error={null}
      />,
    );
    expect(screen.getByText("GEMASTIK").tagName).toBe("STRONG");
    expect(screen.queryByRole("heading", { name: "References" })).not.toBeInTheDocument();
    expect(screen.queryByText("[1] gemastik.pdf")).not.toBeInTheDocument();
    expect(screen.queryByText("alert('xss')")).not.toBeInTheDocument();
  });

  it("renders structured citations alongside the model answer", () => {
    render(
      <Message
        message={{
          id: "msg-2",
          role: "assistant",
          content: "Jawaban dengan sumber [1] dan [2].",
          status: "committed",
          citations: [
            { sourceId: "src-1", title: "UU Pelayanan Publik", location: { pasal: 5 } },
            { sourceId: "src-2", title: "Peraturan Bupati No. 12/2023", location: { halaman: 3 } },
          ],
        }}
        error={null}
      />,
    );
    expect(screen.getByTestId("message-citations")).toBeInTheDocument();
    expect(screen.getByText("UU Pelayanan Publik")).toBeInTheDocument();
    expect(screen.getByText("Peraturan Bupati No. 12/2023")).toBeInTheDocument();
  });

  it("links inline markers and hides citations not used by the answer", () => {
    render(
      <Message
        message={{
          id: "msg-citations",
          role: "assistant",
          content: "Syarat tersedia pada halaman resmi [1].",
          status: "committed",
          citations: [
            {
              referenceId: "1",
              sourceId: "src-1",
              title: "Halaman resmi",
              location: { type: "url", url: "https://example.go.id" },
            },
            {
              referenceId: "2",
              sourceId: "src-2",
              title: "Sumber tidak digunakan",
              location: { type: "url", url: "https://example.go.id/unused" },
            },
          ],
        }}
        error={null}
      />,
    );

    expect(screen.getByRole("link", { name: "[1]" })).toHaveAttribute("href", "#citation-1");
    expect(screen.getByText("Halaman resmi")).toBeInTheDocument();
    expect(screen.queryByText("Sumber tidak digunakan")).not.toBeInTheDocument();
    expect(screen.getByTestId("message-citations").querySelector("li")).toHaveAttribute(
      "id",
      "citation-1",
    );
  });

  it("keeps structured citations when the source markers only appear in a model References section", () => {
    render(
      <Message
        message={{
          id: "msg-reference-section",
          role: "assistant",
          content: [
            "Keberatan dapat diajukan paling lambat 30 hari kerja.",
            "",
            "### Referensi",
            "",
            "- [2] bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.md",
            "- [1] aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md",
          ].join("\n"),
          status: "committed",
          citations: [
            { referenceId: "1", sourceId: "src-1", title: "FAQ PPID", location: { type: "file" } },
            {
              referenceId: "2",
              sourceId: "src-2",
              title: "Alur Keberatan",
              location: { type: "file" },
            },
          ],
        }}
        error={null}
      />,
    );

    expect(screen.getByTestId("message-citations")).toBeInTheDocument();
    expect(screen.getByText("FAQ PPID")).toBeInTheDocument();
    expect(screen.getByText("Alur Keberatan")).toBeInTheDocument();
    expect(screen.queryByText(/bbbbbbbb/)).not.toBeInTheDocument();
  });

  it("links grouped inline markers and shows every citation in the group", () => {
    render(
      <Message
        message={{
          id: "msg-grouped-citations",
          role: "assistant",
          content: "Ketentuan ini bersumber dari beberapa dokumen [1, 3].",
          status: "committed",
          citations: [
            {
              referenceId: "1",
              sourceId: "src-1",
              title: "Sumber pertama",
              location: { type: "file" },
            },
            {
              referenceId: "2",
              sourceId: "src-2",
              title: "Sumber tidak digunakan",
              location: { type: "file" },
            },
            {
              referenceId: "3",
              sourceId: "src-3",
              title: "Sumber ketiga",
              location: { type: "file" },
            },
          ],
        }}
        error={null}
      />,
    );

    expect(screen.getByRole("link", { name: "[1]" })).toHaveAttribute("href", "#citation-1");
    expect(screen.getByRole("link", { name: "[3]" })).toHaveAttribute("href", "#citation-3");
    expect(screen.getByText("Sumber pertama")).toBeInTheDocument();
    expect(screen.getByText("Sumber ketiga")).toBeInTheDocument();
    expect(screen.queryByText("Sumber tidak digunakan")).not.toBeInTheDocument();
  });

  it("uses the legacy citation position when a reference ID is absent", () => {
    render(
      <Message
        message={{
          id: "msg-legacy-citations",
          role: "assistant",
          content: "Informasi tersedia pada sumber [1].",
          status: "committed",
          citations: [
            {
              sourceId: "src-legacy",
              title: "Sumber lama",
              location: { type: "file" },
            },
          ],
        }}
        error={null}
      />,
    );

    expect(screen.getByRole("link", { name: "[1]" })).toHaveAttribute("href", "#citation-1");
    expect(screen.getByText("Sumber lama")).toBeInTheDocument();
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
    expect(
      screen.getByText("Koneksi terputus sebelum jawaban selesai. Silakan coba lagi."),
    ).toBeInTheDocument();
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

describe("GovAgentDialog component", () => {
  const noop = vi.fn();

  it.each([
    {
      name: "consent",
      prompt: {
        kind: "consent" as const,
        consentId: "00000000-0000-4000-8000-000000000001",
        purpose: "Pengumpulan dan pengiriman data untuk layanan PPID",
        fields: ["nama_lengkap", "email"],
      },
      expected: /persetujuan Anda/i,
    },
    {
      name: "review",
      prompt: {
        kind: "review" as const,
        operation: "ppid.create_objection",
        reviewVersion: 0,
        fields: [{ fieldKey: "nama_lengkap", label: "Nama Lengkap", value: "Budi E2E" }],
        attachments: [],
      },
      expected: /ringkasan.*Nama Lengkap.*Budi E2E/is,
    },
    {
      name: "confirmation",
      prompt: {
        kind: "confirmation" as const,
        confirmationId: "00000000-0000-4000-8000-000000000002",
        operation: "ppid.create_objection",
        reviewVersion: 0,
        summary: "Pengajuan keberatan siap dikirim.",
      },
      expected: /siap dikirim/i,
    },
  ])("renders $name gate as an assistant chat message", ({ prompt, expected }) => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({ prompt }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );

    expect(screen.getByTestId("workflow-prompt")).toHaveTextContent(expected);
    expect(screen.getByRole("textbox", { name: "Ketik pertanyaan Anda" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kirim pesan" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /setuju|konfirmasi|review/i }),
    ).not.toBeInTheDocument();
  });

  it("renders prepared documents inside the review chat bubble", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            prompt: {
              kind: "review",
              operation: "ppid.create_information_request",
              reviewVersion: 1,
              fields: [{ fieldKey: "nama", label: "Nama", value: "Budi E2E" }],
              attachments: [
                {
                  id: "attachment-1",
                  displayName: "ktp.pdf",
                  detectedMime: "application/pdf",
                  byteSize: 123,
                  fieldKey: "ktp",
                  eligible: true,
                  reasons: [],
                },
              ],
            },
          }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );

    expect(screen.getByTestId("workflow-prompt")).toHaveTextContent("ktp.pdf");
    expect(
      screen.queryByRole("button", { name: /setuju|konfirmasi|review/i }),
    ).not.toBeInTheDocument();
  });

  it("renders welcome screen when there are no messages", () => {
    render(<GovAgentDialog state={makeState()} onClose={noop} onSend={noop} />);
    expect(screen.getByText("Gov-Agent", { selector: "h2" })).toBeInTheDocument();
    expect(screen.getByText(/asisten layanan publik/)).toBeInTheDocument();
    expect(screen.getByText(/Coba tanyakan tentang/)).toBeInTheDocument();
  });

  it("renders an icon inside each topic card", () => {
    render(<GovAgentDialog state={makeState()} onClose={noop} onSend={noop} />);
    for (const topic of SERVICE_TOPICS) {
      const card = screen.getByRole("button", {
        name: `${topic.title}: ${topic.description}`,
      });
      expect(card.querySelector(".topic-card__icon svg")).not.toBeNull();
    }
  });

  it("renders user message and assistant message", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              {
                id: "u-1",
                role: "user",
                content: "Apa itu KTP?",
                status: "committed",
                citations: [],
              },
              {
                id: "a-1",
                role: "assistant",
                content: "Ini adalah jawaban dari Gov-Agent.",
                status: "committed",
                citations: [],
              },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );
    expect(screen.getByText("Apa itu KTP?")).toBeInTheDocument();
    expect(screen.getByText("Ini adalah jawaban dari Gov-Agent.")).toBeInTheDocument();
  });

  it("renders structured citations in a conversation", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              {
                id: "u-1",
                role: "user",
                content: "Cek bansos",
                status: "committed",
                citations: [],
              },
              {
                id: "a-1",
                role: "assistant",
                content: "Hasil pengecekan [1].",
                status: "committed",
                citations: [{ sourceId: "src-1", title: "Sumber Data", location: { page: 1 } }],
              },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );
    expect(screen.getByText("Sumber Data")).toBeInTheDocument();
  });

  it("renders handoff prompt with input and submit button", () => {
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation({
            messages: [
              {
                id: "u-1",
                role: "user",
                content: "Check status",
                status: "committed",
                citations: [],
              },
            ],
            prompt: {
              kind: "handoff",
              reason: "Diteruskan ke petugas",
            },
          }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Ketik pertanyaan Anda" })).toBeInTheDocument();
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
      />,
    );
    expect(
      screen.getByText("Koneksi terputus sebelum jawaban selesai. Silakan coba lagi."),
    ).toBeInTheDocument();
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
      />,
    );
    expect(screen.getByText("Gov-Agent sedang menyiapkan jawaban…")).toBeInTheDocument();
  });

  it("shows the live MCP tool status while streaming", () => {
    render(
      <GovAgentDialog
        state={makeState({
          status: "streaming",
          toolStatuses: {
            "ppid.search_public_information": "started",
          },
          conversation: makeConversation({
            messages: [
              { id: "u-1", role: "user", content: "Cari DIP", status: "committed", citations: [] },
            ],
          }),
        })}
        onClose={noop}
        onSend={noop}
      />,
    );

    expect(screen.getByTestId("tool-status")).toHaveTextContent(
      "Menghubungi search public information",
    );
  });

  it("does not send a ready document without an explicit instruction", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <GovAgentDialog
        state={makeState({
          conversation: makeConversation(),
        })}
        onClose={noop}
        onSend={onSend}
        attachments={[
          {
            clientId: "client-1",
            file: new File(["document"], "dokumen.pdf", {
              type: "application/pdf",
            }),
            uploadStatus: "ready",
            contextStatus: "ready",
            progress: 100,
            attachmentId: "00000000-0000-4000-8000-000000000099",
            uploadUrl: null,
            idempotencyKey: "00000000-0000-4000-8000-000000000098",
            error: null,
          },
        ]}
      />,
    );

    const sendButton = screen.getByRole("button", { name: "Kirim pesan" });
    expect(sendButton).toBeDisabled();
    await user.click(sendButton);

    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends explicit text with a ready document", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <GovAgentDialog
        state={makeState({ conversation: makeConversation() })}
        onClose={noop}
        onSend={onSend}
        attachments={[
          {
            clientId: "client-2",
            file: new File(["document"], "dokumen.pdf", {
              type: "application/pdf",
            }),
            uploadStatus: "ready",
            contextStatus: "ready",
            progress: 100,
            attachmentId: "00000000-0000-4000-8000-000000000100",
            uploadUrl: null,
            idempotencyKey: "00000000-0000-4000-8000-000000000101",
            error: null,
          },
        ]}
      />,
    );

    await user.type(
      screen.getByRole("textbox", { name: "Ketik pertanyaan Anda" }),
      "  Ringkas dokumen ini  ",
    );
    await user.click(screen.getByRole("button", { name: "Kirim pesan" }));

    expect(onSend).toHaveBeenCalledWith("Ringkas dokumen ini", [
      "00000000-0000-4000-8000-000000000100",
    ]);
  });
});
