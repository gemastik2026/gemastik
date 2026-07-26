import { z } from "zod";

export const publicWorkflowStateSchema = z.enum([
  "routing", "answering", "awaiting_consent", "collecting_fields",
  "awaiting_review", "awaiting_confirmation", "executing_tool",
  "completed", "handoff", "failed",
]);
export type PublicWorkflowState = z.infer<typeof publicWorkflowStateSchema>;

export const turnInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    text: z.string().trim().min(1).max(8_000),
    attachmentIds: z.array(z.string().uuid()).max(10).default([]),
  }).strict(),
  z.object({
    type: z.literal("field"),
    fieldKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
    value: z.string().min(1).max(8_000),
  }).strict(),
  z.object({
    type: z.literal("consent"),
    consentId: z.uuid(),
    accepted: z.boolean(),
  }).strict(),
  z.object({
    type: z.literal("review"),
    accepted: z.boolean(),
    editField: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
  }).strict(),
  z.object({
    type: z.literal("confirmation"),
    confirmationId: z.uuid(),
    accepted: z.boolean(),
  }).strict(),
]);
export type TurnInput = z.infer<typeof turnInputSchema>;

export const turnRequestSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: z.uuid(),
  input: turnInputSchema,
}).strict();
export type TurnRequest = z.infer<typeof turnRequestSchema>;

const citationSchema = z.object({
  sourceId: z.uuid(),
  title: z.string().min(1).max(200),
  location: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
}).strict();

const fieldPromptSchema = z.object({
  kind: z.literal("field"),
  fieldKey: z.string(),
  label: z.string(),
  fieldType: z.enum(["text", "textarea", "email", "phone", "date", "number", "select", "boolean"]),
  required: z.boolean(),
  options: z.array(z.string()).max(100),
}).strict();
export const promptDescriptorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("consent"),
    consentId: z.uuid(),
    purpose: z.string().min(1).max(500),
    fields: z.array(z.string()).min(1),
  }).strict(),
  fieldPromptSchema,
  z.object({
    kind: z.literal("review"),
    operation: z.string().min(1).max(200),
    reviewVersion: z.number().int().nonnegative(),
    fields: z.array(z.object({
      fieldKey: z.string(),
      label: z.string(),
      maskedValue: z.string(),
    }).strict()),
    attachments: z.array(z.object({
      id: z.string(),
      displayName: z.string(),
      detectedMime: z.string().nullable(),
      byteSize: z.number().int().nonnegative(),
      fieldKey: z.string(),
      eligible: z.boolean(),
      reasons: z.array(z.string()),
    }).strict()).optional(),
  }).strict(),
  z.object({
    kind: z.literal("confirmation"),
    confirmationId: z.uuid(),
    operation: z.string().min(1).max(200),
    reviewVersion: z.number().int().nonnegative(),
    summary: z.string().min(1).max(1_000),
  }).strict(),
  z.object({
    kind: z.literal("handoff"),
    reason: z.string().min(1).max(500),
  }).strict(),
]);
export type PromptDescriptor = z.infer<typeof promptDescriptorSchema>;

export const streamEventSchema = z.discriminatedUnion("type", [
  z.object({
    version: z.literal(1), type: z.literal("session"),
    conversationId: z.uuid(), snapshotVersion: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("state"),
    state: publicWorkflowStateSchema,
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("token"), delta: z.string().max(4_096),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("citation"),
    citation: citationSchema,
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("prompt"),
    prompt: promptDescriptorSchema,
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("tool_status"),
    tool: z.string().regex(/^[a-zA-Z0-9_.:-]{1,120}$/),
    status: z.enum(["started", "succeeded", "failed", "unknown"]),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("error"),
    code: z.enum([
      "INVALID_REQUEST", "UNAUTHORIZED", "ORIGIN_REJECTED", "RATE_LIMITED",
      "VERSION_CONFLICT", "OLLAMA_UNAVAILABLE", "RETRIEVAL_EMPTY",
      "MCP_UNAVAILABLE", "MUTATION_UNKNOWN", "SCOPE_VIOLATION",
      "SNAPSHOT_INVALID", "INTERNAL_ERROR",
    ]),
    retryable: z.boolean(),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("done"),
    messageId: z.uuid().nullable(), finalState: publicWorkflowStateSchema,
    snapshotVersion: z.number().int().nonnegative(),
  }).strict(),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

export const workflowSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  state: publicWorkflowStateSchema,
  intent: z.enum(["information", "status", "submit"]).nullable(),
  selectedSkillId: z.uuid().nullable(),
  sensitiveRefs: z.record(z.string(), z.uuid()),
  completedFields: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)),
  pendingPrompt: promptDescriptorSchema.nullable(),
  confirmationId: z.uuid().nullable(),
  mutationActionId: z.uuid().nullable(),
  caseReference: z.string().max(200).nullable(),
  reviewVersion: z.number().int().nonnegative().nullable(),
  operation: z.string().max(200).nullable(),
  attachmentRefs: z.array(z.object({
    attachmentId: z.uuid(),
    displayName: z.string().min(1).max(255),
    detectedMime: z.string().min(1).max(127),
    byteSize: z.number().int().nonnegative(),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
    fieldKey: z.string().regex(/^[a-z][a-z0-9_]*$/).nullable(),
    purpose: z.enum(["context", "form"]),
  }).strict()).max(10).optional(),
}).strict();
export type WorkflowSnapshot = z.infer<typeof workflowSnapshotSchema>;

export const conversationViewSchema = z.object({
  conversationId: z.uuid(),
  version: z.number().int().nonnegative(),
  state: publicWorkflowStateSchema,
  messages: z.array(z.object({
    id: z.uuid(),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    status: z.enum(["committed", "failed"]),
    citations: z.array(citationSchema),
  }).strict()),
  prompt: promptDescriptorSchema.nullable(),
}).strict();
export type ConversationView = z.infer<typeof conversationViewSchema>;
