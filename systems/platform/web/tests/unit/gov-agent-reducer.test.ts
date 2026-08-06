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
    attachments: [{
      clientId: "client-1",
      file: new File(["file"], summary.displayName, { type: summary.detectedMime }),
      uploadStatus: "ready" as const,
      contextStatus: "ready" as const,
      progress: 100,
      attachmentId,
      uploadUrl: null,
      idempotencyKey: "00000000-0000-4000-8000-000000000002",
      error: null,
    }],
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
