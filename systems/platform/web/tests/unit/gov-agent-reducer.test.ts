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
      activeService: null,
      mcpApp: null,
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
    expect(messageAttachments(next.conversation?.messages[0])).toEqual([summary]);
  });

  it("keeps pending attachments when a text message has no attachment IDs", () => {
    const state = stateWithPendingAttachment();
    const next = govAgentReducer(state, {
      type: "message_sent",
      text: "Pertanyaan biasa",
      attachments: [],
    });

    expect(next.attachments).toHaveLength(1);
    expect(messageAttachments(next.conversation?.messages[0])).toEqual([]);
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

describe("govAgentReducer service offer card transitions", () => {
  const offerId = "00000000-0000-4000-8000-000000000401";
  const serviceId = "00000000-0000-4000-8000-000000000402";
  const pendingPrompt = {
    kind: "service_offer" as const,
    offerId,
    serviceId,
    serviceName: "Status PPID",
    connectionName: "Koneksi PPID",
    institution: "PPID",
    summary: "Ringkasan layanan.",
    switchingFrom: null,
    createdAt: "2026-12-17T01:00:00.000Z",
    expiresAt: "2026-12-17T01:15:00.000Z",
  };
  const baseState = {
    ...INITIAL_STATE,
    conversation: {
      conversationId: "00000000-0000-4000-8000-000000000410",
      version: 1,
      state: "active" as const,
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000411",
          role: "user" as const,
          content: "Saya ingin status PPID",
          status: "committed" as const,
          citations: [],
          attachments: [],
        },
      ],
      prompt: null,
      activeService: null,
      mcpApp: null,
    },
  };

  it("merges prompt events by offerId into exactly one card", () => {
    const first = govAgentReducer(baseState, { type: "prompt", prompt: pendingPrompt });
    const second = govAgentReducer(first, {
      type: "prompt",
      prompt: { ...pendingPrompt, serviceName: "Status PPID Terbaru" },
    });
    const cards = second.conversation!.messages.filter(
      (message) => "kind" in message && message.kind === "service_offer",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "service_offer",
      id: offerId,
      state: "pending",
      serviceName: "Status PPID Terbaru",
      createdAt: "2026-12-17T01:00:00.000Z",
    });
  });

  it("keeps the card locked through done and reloading until server state arrives", () => {
    const prompted = govAgentReducer(baseState, { type: "prompt", prompt: pendingPrompt });
    const processing = govAgentReducer(prompted, {
      type: "offer_decision_started",
      offerId,
      accepted: true,
    });
    const done = govAgentReducer(processing, {
      type: "done",
      messageId: "00000000-0000-4000-8000-000000000412",
      snapshotVersion: 2,
      finalState: "active",
    });
    const reloading = govAgentReducer(done, { type: "reloading" });
    expect(reloading.offerActivity[offerId]).toBe("processing");
    expect(
      reloading.conversation!.messages.filter(
        (message) => "kind" in message && message.kind === "service_offer",
      ),
    ).toHaveLength(1);

    const loaded = govAgentReducer(reloading, {
      type: "conversation_loaded",
      conversation: {
        ...reloading.conversation!,
        version: 2,
        prompt: null,
        activeService: null,
        mcpApp: null,
        messages: [
          requiredValue(baseState.conversation.messages[0]),
          {
            kind: "service_offer",
            id: offerId,
            role: "assistant",
            serviceId,
            serviceName: "Status PPID",
            connectionName: "Koneksi PPID",
            institution: "PPID",
            summary: "Ringkasan layanan.",
            switchingFrom: null,
            state: "accepted",
            createdAt: "2026-12-17T01:00:00.000Z",
            expiresAt: "2026-12-17T01:15:00.000Z",
            decidedAt: "2026-12-17T01:05:00.000Z",
            activationFailed: false,
          },
        ],
      },
    });
    expect(loaded.offerActivity).toEqual({});
    expect(loaded.conversation!.messages[1]).toMatchObject({
      kind: "service_offer",
      state: "accepted",
      decidedAt: "2026-12-17T01:05:00.000Z",
    });
  });

  it("marks a failed reload check and clears it on the next authoritative reload", () => {
    const prompted = govAgentReducer(baseState, { type: "prompt", prompt: pendingPrompt });
    const checking = govAgentReducer(prompted, { type: "offer_checking", offerId });
    expect(checking.offerActivity[offerId]).toBe("checking");
    const failed = govAgentReducer(checking, { type: "offer_check_failed", offerId });
    expect(failed.offerActivity[offerId]).toBe("check_failed");
    const loaded = govAgentReducer(failed, {
      type: "conversation_loaded",
      conversation: baseState.conversation,
    });
    expect(loaded.offerActivity).toEqual({});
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
          activeService: null,
          mcpApp: null,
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

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function messageAttachments(
  message: import("@/lib/gov-agent/contracts").ConversationMessage | undefined,
) {
  return message && !("kind" in message) ? message.attachments : undefined;
}
