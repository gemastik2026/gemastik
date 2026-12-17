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
      /** Optional marker: the citizen is discussing this form field in chat. */
      formFocus: z
        .string()
        .regex(/^[a-z][a-z0-9_.]{0,199}$/)
        .optional(),
      /** Context deliberately shared by a form app for the next model turn. */
      appContext: z.string().max(2_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("form_assist"),
      draftId: z.uuid(),
      fieldKey: z.string().regex(/^[a-z][a-z0-9_.]{0,199}$/),
      action: z.enum(["draft", "formalize", "shorten", "explain", "read_document"]),
      text: z.string().trim().max(2_000).optional(),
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
      reviewVersion: z.number().int().nonnegative().optional(),
      operationId: z.uuid().optional(),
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
  z
    .object({
      type: z.literal("cancel"),
      operationId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("service_selection"),
      offerId: z.uuid(),
      accepted: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("end_service"),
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

export const skillActivationStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    activations: z
      .array(
        z
          .object({
            skillId: z.uuid(),
            revisionId: z.uuid(),
            activatedAtVersion: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(32),
  })
  .strict();
export type SkillActivationState = z.infer<typeof skillActivationStateSchema>;

const citationUrlSchema = z
  .url()
  .max(2_048)
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  }, "Citation URL must use HTTP(S)");

export const citationSchema = z
  .object({
    sourceId: z.uuid(),
    referenceId: z
      .string()
      .regex(/^[1-9][0-9]{0,3}$/)
      .optional(),
    title: z.string().min(1).max(200),
    location: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    links: z.array(citationUrlSchema).max(50).optional(),
    images: z.array(citationUrlSchema).max(50).optional(),
  })
  .strict();
export type Citation = z.infer<typeof citationSchema>;

export const promptDescriptorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("review_consent"),
      consentId: z.uuid(),
      operation: z.string().min(1).max(200),
      reviewVersion: z.number().int().nonnegative(),
      fields: z
        .array(
          z
            .object({
              fieldKey: z.string(),
              label: z.string(),
              value: z.string(),
            })
            .strict(),
        )
        .min(1),
      attachments: z
        .array(
          z
            .object({
              id: z.string(),
              displayName: z.string(),
              detectedMime: z.string().nullable(),
              byteSize: z.number().int().nonnegative(),
              fieldKey: z.string(),
              label: z.string().optional(),
              eligible: z.boolean(),
              reasons: z.array(z.string()),
            })
            .strict(),
        )
        .optional(),
      institution: z.string().min(1).max(200).optional(),
      service: z.string().min(1).max(200).optional(),
      action: z.string().min(1).max(120).optional(),
      consequence: z.string().min(1).max(1_000).optional(),
      operationId: z.uuid().optional(),
      expiresAt: z.iso.datetime().optional(),
      documents: z
        .array(
          z
            .object({
              fieldKey: z.string().min(1).max(80),
              label: z.string().min(1).max(120),
              required: z.boolean(),
            })
            .strict(),
        )
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("consent"),
      consentId: z.uuid(),
      purpose: z.string().min(1).max(500),
      fields: z.array(z.string()).min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("review"),
      operation: z.string().min(1).max(200),
      reviewVersion: z.number().int().nonnegative(),
      fields: z.array(
        z
          .object({
            fieldKey: z.string(),
            label: z.string(),
            value: z.string(),
          })
          .strict(),
      ),
      attachments: z
        .array(
          z
            .object({
              id: z.string(),
              displayName: z.string(),
              detectedMime: z.string().nullable(),
              byteSize: z.number().int().nonnegative(),
              fieldKey: z.string(),
              label: z.string().optional(),
              eligible: z.boolean(),
              reasons: z.array(z.string()),
            })
            .strict(),
        )
        .optional(),
      institution: z.string().min(1).max(200).optional(),
      service: z.string().min(1).max(200).optional(),
      action: z.string().min(1).max(120).optional(),
      consequence: z.string().min(1).max(1_000).optional(),
      operationId: z.uuid().optional(),
      expiresAt: z.iso.datetime().optional(),
      documents: z
        .array(
          z
            .object({
              fieldKey: z.string().min(1).max(80),
              label: z.string().min(1).max(120),
              required: z.boolean(),
            })
            .strict(),
        )
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("confirmation"),
      confirmationId: z.uuid(),
      operation: z.string().min(1).max(200),
      reviewVersion: z.number().int().nonnegative(),
      summary: z.string().min(1).max(1_000),
      institution: z.string().min(1).max(200).optional(),
      service: z.string().min(1).max(200).optional(),
      action: z.string().min(1).max(120).optional(),
      consequence: z.string().min(1).max(1_000).optional(),
      operationId: z.uuid().optional(),
      expiresAt: z.iso.datetime().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("service_offer"),
      offerId: z.uuid(),
      serviceId: z.uuid(),
      serviceName: z.string().min(1).max(200),
      connectionName: z.string().min(1).max(200).nullable().optional(),
      institution: z.string().min(1).max(200),
      summary: z.string().max(1_024).default(""),
      switchingFrom: z.string().min(1).max(200).nullable().default(null),
      createdAt: z.iso.datetime().optional(),
      expiresAt: z.iso.datetime().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("handoff"),
      reason: z.string().min(1).max(500),
    })
    .strict(),
]);
export type PromptDescriptor = z.infer<typeof promptDescriptorSchema>;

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

export const conversationTextMessageSchema = z
  .object({
    id: z.uuid(),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    status: z.enum(["committed", "failed"]),
    citations: z.array(citationSchema).default([]),
    attachments: z.array(conversationAttachmentSummarySchema).default([]),
  })
  .strict();
export type ConversationTextMessage = z.infer<typeof conversationTextMessageSchema>;

export const serviceOfferStateSchema = z.enum([
  "pending",
  "accepted",
  "rejected",
  "expired",
  "superseded",
  "unavailable",
]);
export type ServiceOfferState = z.infer<typeof serviceOfferStateSchema>;

export const serviceOfferMessageSchema = z
  .object({
    kind: z.literal("service_offer"),
    id: z.uuid(),
    role: z.literal("assistant"),
    serviceId: z.uuid(),
    serviceName: z.string().min(1).max(200),
    connectionName: z.string().min(1).max(200).nullable().default(null),
    institution: z.string().min(1).max(200),
    summary: z.string().max(1_024).default(""),
    switchingFrom: z.string().min(1).max(200).nullable().default(null),
    state: serviceOfferStateSchema,
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    decidedAt: z.iso.datetime().nullable().default(null),
    activationFailed: z.boolean().default(false),
  })
  .strict();
export type ServiceOfferMessage = z.infer<typeof serviceOfferMessageSchema>;
export const conversationMessageSchema = z.union([
  conversationTextMessageSchema,
  serviceOfferMessageSchema,
]);
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

export const conversationViewSchema = z
  .object({
    conversationId: z.uuid(),
    version: z.number().int().nonnegative(),
    state: publicWorkflowStateSchema,
    messages: z.array(conversationMessageSchema),
    prompt: promptDescriptorSchema.nullable(),
    activeService: z
      .object({
        skillId: z.uuid(),
        name: z.string().min(1).max(200),
        institution: z.string().min(1).max(200),
        activationVersion: z.number().int().nonnegative(),
      })
      .strict()
      .nullable()
      .default(null),
    mcpApp: z
      .object({
        view: z.enum(["status"]),
        openerTool: z.string().min(1).max(200),
        resourceUri: z.string().min(1).max(2048),
        title: z.string().min(1).max(200),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();

export type ConversationView = z.infer<typeof conversationViewSchema>;

export const gateStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    checklist: z
      .object({
        fieldsComplete: z.boolean(),
        consentRecorded: z.boolean(),
        reviewAcknowledged: z.boolean(),
        confirmationAccepted: z.boolean(),
      })
      .strict(),
    pendingPrompt: promptDescriptorSchema.nullable(),
    consentId: z.uuid().nullable(),
    confirmationId: z.uuid().nullable(),
    reviewVersion: z.number().int().nonnegative(),
    operation: z.string().max(200).nullable(),
    operationId: z.uuid().nullable().default(null),
    pendingArguments: z.record(z.string(), z.unknown()).nullable(),
    validationFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .default(null),
  })
  .strict();
export type GateState = z.infer<typeof gateStateSchema>;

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
      type: z.literal("citation"),
      citation: citationSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("prompt"),
      prompt: promptDescriptorSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("tool_status"),
      tool: z.string().regex(/^[a-zA-Z0-9_.:-]{1,120}$/),
      status: z.enum(["started", "succeeded", "failed", "unknown"]),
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
        "RETRIEVAL_UNAVAILABLE",
        "MCP_UNAVAILABLE",
        "MUTATION_UNKNOWN",
        "SCOPE_VIOLATION",
        "SNAPSHOT_INVALID",
        "ATTACHMENT_CONTEXT_NOT_READY",
        "TOOL_LIMIT_REACHED",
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
