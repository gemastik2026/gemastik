import { z } from "zod";

export const attachmentStateSchema = z.enum([
  "uploading",
  "validating",
  "processing",
  "ready",
  "attached_to_form",
  "submitted",
  "rejected",
  "failed",
  "expired",
  "deleted",
]);
export type AttachmentState = z.infer<typeof attachmentStateSchema>;

export const attachmentContextStateSchema = z.enum(["pending", "ready", "failed", "unavailable"]);
export type AttachmentContextState = z.infer<typeof attachmentContextStateSchema>;

const attachmentViewBase = z
  .object({
    id: z.uuid(),
    conversationId: z.uuid(),
    displayName: z.string().min(1).max(260),
    declaredMime: z.string().min(1).max(127),
    detectedMime: z.string().min(1).max(127).nullable(),
    byteSize: z.number().int().nonnegative(),
    checksum: z.string().length(64),
    state: attachmentStateSchema,
    objectRef: z.string().min(1).max(512),
    expiresAt: z.iso.datetime(),
    safeFailureCode: z.string().max(100).nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export const attachmentViewSchema = attachmentViewBase;
export type AttachmentView = z.infer<typeof attachmentViewSchema>;

export const createUploadIntentSchema = z
  .object({
    displayName: z.string().min(1).max(260),
    declaredMime: z.string().min(1).max(127),
    declaredBytes: z.number().int().positive(),
    idempotencyKey: z.string().min(1),
  })
  .strict();

export const finalizeUploadSchema = z
  .object({
    idempotencyKey: z.string().min(1),
  })
  .strict();
