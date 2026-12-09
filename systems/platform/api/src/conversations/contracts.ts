import { z } from "zod";

export const publicWorkflowStateSchema = z.enum([
  "active",
  "awaiting_consent",
  "awaiting_review",
  "awaiting_confirmation",
  "executing_tool",
  "completed",
  "handoff",
  "failed",
]);
export type PublicWorkflowState = z.infer<typeof publicWorkflowStateSchema>;

export const turnInputSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("message"),
      text: z.string().trim().min(1).max(8_000),
      attachmentIds: z.array(z.uuid()).max(10).default([]),
    })
    .strict(),
  z
    .object({
      type: z.literal("consent"),
      consentId: z.uuid(),
      accepted: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("review"),
      accepted: z.boolean(),
      editField: z
        .string()
        .regex(/^[a-z][a-z0-9_]*$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("confirmation"),
      confirmationId: z.uuid(),
      accepted: z.boolean(),
    })
    .strict(),
]);
export type TurnInput = z.infer<typeof turnInputSchema>;

export const turnRequestSchema = z
  .object({
    expectedVersion: z.number().int().nonnegative(),
    idempotencyKey: z.uuid(),
    input: turnInputSchema,
  })
  .strict();
export type TurnRequest = z.infer<typeof turnRequestSchema>;

export const conversationAttachmentSummarySchema = z
  .object({
    id: z.uuid(),
    displayName: z.string().min(1).max(260),
    detectedMime: z.string().min(1).max(127),
    byteSize: z.number().int().nonnegative(),
    contextKind: z.enum(["native_image", "document", "unavailable"]),
    contextState: z.enum(["pending", "ready", "failed", "unavailable"]),
  })
  .strict();

export type ConversationAttachmentSummary = z.infer<typeof conversationAttachmentSummarySchema>;

export const conversationViewSchema = z
  .object({
    conversationId: z.uuid(),
    version: z.number().int().nonnegative(),
    state: publicWorkflowStateSchema,
    messages: z.array(
      z
        .object({
          id: z.uuid(),
          role: z.enum(["user", "assistant"]),
          content: z.string(),
          status: z.enum(["committed", "failed"]),
          citations: z.array(z.record(z.string(), z.unknown())).default([]),
          attachments: z.array(conversationAttachmentSummarySchema).default([]),
        })
        .strict(),
    ),
    prompt: z.record(z.string(), z.unknown()).nullable(),
  })
  .strict();

export type ConversationView = z.infer<typeof conversationViewSchema>;

export const streamEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      version: z.literal(1),
      type: z.literal("session"),
      conversationId: z.uuid(),
      snapshotVersion: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("state"),
      state: publicWorkflowStateSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("token"),
      delta: z.string().max(4_096),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("error"),
      code: z.enum([
        "INVALID_REQUEST",
        "UNAUTHORIZED",
        "ORIGIN_REJECTED",
        "RATE_LIMITED",
        "VERSION_CONFLICT",
        "OLLAMA_UNAVAILABLE",
        "RETRIEVAL_EMPTY",
        "MCP_UNAVAILABLE",
        "MUTATION_UNKNOWN",
        "SCOPE_VIOLATION",
        "SNAPSHOT_INVALID",
        "ATTACHMENT_CONTEXT_NOT_READY",
        "INTERNAL_ERROR",
      ]),
      retryable: z.boolean(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("done"),
      messageId: z.uuid().nullable(),
      finalState: publicWorkflowStateSchema,
      snapshotVersion: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

export function encodeStreamEvent(event: StreamEvent): string {
  return `${JSON.stringify(event)}\n`;
}
