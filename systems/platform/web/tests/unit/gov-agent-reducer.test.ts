import { describe, expect, it } from "vitest";
import { govAgentReducer, INITIAL_STATE } from "@/components/gov-agent/reducer";
import type { ConversationAttachmentSummary } from "@/lib/gov-agent/contracts";

const attachmentId = "00000000-0000-4000-8000-000000000001";

const summary: ConversationAttachmentSummary = {
  id: attachmentId,
  displayName: "Proposal.docx",
  detectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  byteSize: 1024,
  contextKind: "document",
  contextState: "ready",
};

function stateWithPendingAttachment() {
  return {
    ...INITIAL_STATE,
    conversation: {
      conversationId: "00000000-0000-4000-8000-000000000010",
      version: 0,
      state: "active" as const,
      messages: [],
      prompt: null,
    },
    attachments: [
      {
        clientId: "client-1",
        file: new File(["file"], summary.displayName, { type: summary.detectedMime }),
        uploadStatus: "ready" as const,
        contextStatus: "ready" as const,
        progress: 100,
        attachmentId,
        uploadUrl: null,
        idempotencyKey: "00000000-0000-4000-8000-000000000002",
        error: null,
      },
    ],
  };
}

describe("govAgentReducer message attachment transitions", () => {
  it("moves sent attachment summaries into the optimistic user message", () => {
    const next = govAgentReducer(stateWithPendingAttachment(), {
      type: "message_sent",
      text: "Baca file ini",
      attachments: [summary],
    });

    expect(next.attachments).toEqual([]);
    expect(next.conversation?.messages[0]?.attachments).toEqual([summary]);
  });

  it("keeps pending attachments when a text message has no attachment IDs", () => {
    const state = stateWithPendingAttachment();
    const next = govAgentReducer(state, {
      type: "message_sent",
      text: "Pertanyaan biasa",
      attachments: [],
    });

    expect(next.attachments).toHaveLength(1);
    expect(next.conversation?.messages[0]?.attachments).toEqual([]);
  });
});

describe("govAgentReducer form focus transitions", () => {
  it("keeps a removable discussion marker for the focused field", () => {
    const focused = govAgentReducer(INITIAL_STATE, {
      type: "form_focus",
      fieldKey: "tujuan_penggunaan",
      label: "Tujuan penggunaan",
    });
    expect(focused.formFocus).toEqual({
      fieldKey: "tujuan_penggunaan",
      label: "Tujuan penggunaan",
    });
    expect(govAgentReducer(focused, { type: "form_focus_clear" }).formFocus).toBeNull();
  });
});

describe("govAgentReducer citation transitions", () => {
  it("preserves complete citation metadata from a streamed citation event", () => {
    const next = govAgentReducer(
      {
        ...INITIAL_STATE,
        conversation: {
          conversationId: "00000000-0000-4000-8000-000000000010",
          version: 0,
          state: "active",
          messages: [],
          prompt: null,
        },
      },
      {
        type: "citation",
        sourceId: "00000000-0000-4000-8000-000000000003",
        referenceId: "4",
        title: "Alur Permohonan",
        location: { type: "url", url: "https://example.go.id/permohonan" },
        links: ["https://example.go.id/formulir.pdf"],
        images: ["https://example.go.id/alur.png"],
      },
    );

    expect(next.draftAssistant?.citations[0]).toMatchObject({
      referenceId: "4",
      links: ["https://example.go.id/formulir.pdf"],
      images: ["https://example.go.id/alur.png"],
    });
  });
});
