import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  conversationViewSchema,
  publicWorkflowStateSchema,
  promptDescriptorSchema,
  streamEventSchema,
  turnRequestSchema,
} from "@/lib/gov-agent/contracts";

describe("reduced public workflow state", () => {
  it("accepts the SDK-era states and rejects the removed ones", () => {
    for (const state of [
      "active",
      "awaiting_consent",
      "awaiting_review",
      "awaiting_confirmation",
      "executing_tool",
      "completed",
      "handoff",
      "failed",
    ]) {
      expect(publicWorkflowStateSchema.parse(state)).toBe(state);
    }
    for (const removed of ["routing", "collecting_fields", "answering"]) {
      expect(() => publicWorkflowStateSchema.parse(removed)).toThrow();
    }
  });
});

describe("turn inputs", () => {
  it("accepts message and typed gate turns", () => {
    const base = { expectedVersion: 0, idempotencyKey: crypto.randomUUID() };
    expect(
      turnRequestSchema.parse({
        ...base,
        input: { type: "message", text: "halo", attachmentIds: [] },
      }).input.type,
    ).toBe("message");
    expect(
      turnRequestSchema.parse({
        ...base,
        input: { type: "consent", consentId: crypto.randomUUID(), accepted: true },
      }).input.type,
    ).toBe("consent");
    expect(
      turnRequestSchema.parse({ ...base, input: { type: "review", accepted: true } }).input.type,
    ).toBe("review");
    expect(
      turnRequestSchema.parse({
        ...base,
        input: { type: "confirmation", confirmationId: crypto.randomUUID(), accepted: false },
      }).input.type,
    ).toBe("confirmation");
  });

  it("rejects the removed field turn type", () => {
    expect(() =>
      turnRequestSchema.parse({
        expectedVersion: 0,
        idempotencyKey: crypto.randomUUID(),
        input: { type: "field", fieldKey: "nik", value: "123" },
      }),
    ).toThrow();
  });
});

describe("prompt descriptors", () => {
  it("rejects the removed field prompt kind", () => {
    expect(() =>
      promptDescriptorSchema.parse({
        kind: "field",
        fieldKey: "nik",
        label: "NIK",
        fieldType: "text",
        required: true,
        options: [],
      }),
    ).toThrow();
  });

  it("accepts a review prompt with raw values", () => {
    const parsed = promptDescriptorSchema.parse({
      kind: "review",
      operation: "ppid_submit_request",
      reviewVersion: 0,
      fields: [{ fieldKey: "nik", label: "NIK", value: "3201234567890001" }],
    });
    expect(parsed.kind).toBe("review");
  });
});

describe("conversation attachment contracts", () => {
  it("fills an empty attachment list for legacy messages", () => {
    const view = conversationViewSchema.parse({
      conversationId: crypto.randomUUID(),
      version: 0,
      state: "active",
      messages: [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: "Tolong cek dokumen ini.",
          status: "committed",
          citations: [],
        },
      ],
      prompt: null,
    });

    expect(view.messages[0].attachments).toEqual([]);
  });

  it("accepts safe attachment summaries and the readiness stream error", () => {
    const attachmentId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();
    const view = conversationViewSchema.parse({
      conversationId,
      version: 1,
      state: "active",
      messages: [
        {
          id: messageId,
          role: "user",
          content: "Baca file ini.",
          status: "committed",
          citations: [],
          attachments: [
            {
              id: attachmentId,
              displayName: "Proposal.docx",
              detectedMime:
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              byteSize: 1024,
              contextKind: "document",
              contextState: "ready",
            },
          ],
        },
      ],
      prompt: null,
    });
    expect(view.messages[0].attachments[0]).toMatchObject({
      id: attachmentId,
      displayName: "Proposal.docx",
      contextState: "ready",
    });

    expect(
      streamEventSchema.parse({
        version: 1,
        type: "error",
        code: "ATTACHMENT_CONTEXT_NOT_READY",
        retryable: false,
      }),
    ).toMatchObject({ code: "ATTACHMENT_CONTEXT_NOT_READY" });
  });

  it("declares the message attachment ID column in the migration", () => {
    const migration = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/20260806190000_chat_message_attachment_references.sql",
      ),
      "utf8",
    );
    expect(migration).toContain("attachment_ids uuid[]");
    expect(migration).toContain("agent_messages_attachment_ids_array_check");
  });

  it("accepts HTTP citation page, document, and image URLs only", () => {
    const sourceId = crypto.randomUUID();
    const message = {
      id: crypto.randomUUID(),
      role: "assistant" as const,
      content: "Jawaban resmi.",
      status: "committed" as const,
      citations: [
        {
          sourceId,
          referenceId: "4",
          title: "Permohonan Informasi",
          location: {
            type: "url",
            url: "https://example.go.id/permohonan",
          },
          links: ["https://example.go.id/formulir.pdf"],
          images: ["https://example.go.id/alur.png"],
        },
      ],
      attachments: [],
    };
    const view = conversationViewSchema.parse({
      conversationId: crypto.randomUUID(),
      version: 1,
      state: "active",
      messages: [message],
      prompt: null,
    });

    expect(view.messages[0].citations[0]).toMatchObject({
      referenceId: "4",
      links: ["https://example.go.id/formulir.pdf"],
      images: ["https://example.go.id/alur.png"],
    });

    expect(
      conversationViewSchema.parse({
        ...view,
        messages: [
          { ...message, citations: [{ ...message.citations[0], referenceId: undefined }] },
        ],
      }).messages[0].citations[0].referenceId,
    ).toBeUndefined();

    for (const referenceId of ["0", "10000"]) {
      expect(() =>
        conversationViewSchema.parse({
          ...view,
          messages: [
            {
              ...message,
              citations: [{ ...message.citations[0], referenceId }],
            },
          ],
        }),
      ).toThrow();
    }

    expect(() =>
      conversationViewSchema.parse({
        conversationId: crypto.randomUUID(),
        version: 1,
        state: "active",
        messages: [
          {
            ...message,
            citations: [
              {
                ...message.citations[0],
                links: ["javascript:alert(1)"],
              },
            ],
          },
        ],
        prompt: null,
      }),
    ).toThrow();
  });
});
