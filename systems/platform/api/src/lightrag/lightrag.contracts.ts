import { z } from "zod";

export const opaqueKeySchema = z.string().regex(/^[a-f0-9]{64}$/);

export const adapterMediaTypeSchema = z.enum([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
export type AdapterMediaType = z.infer<typeof adapterMediaTypeSchema>;

export const documentMetadataSchema = z
  .object({
    documentKey: opaqueKeySchema,
    filename: z.string().min(1).max(180),
    mediaType: adapterMediaTypeSchema,
    contentChecksum: opaqueKeySchema,
    pipelineHash: opaqueKeySchema,
  })
  .strict();
export type DocumentMetadata = z.infer<typeof documentMetadataSchema>;

export const documentStateSchema = z.enum([
  "pending",
  "processing",
  "processed",
  "deleting",
  "deleted",
  "failed",
]);

export const documentMutationResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    documentKey: opaqueKeySchema,
    status: documentStateSchema,
    replayed: z.boolean(),
  })
  .strict();

export const documentStatusResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    documentKey: opaqueKeySchema,
    status: documentStateSchema,
    contentChecksum: opaqueKeySchema,
    pipelineHash: opaqueKeySchema,
    failure: z
      .object({
        code: z.string().min(1).max(100),
        retryable: z.boolean(),
      })
      .loose()
      .nullable(),
    derivative: z
      .object({
        mediaType: z.literal("application/pdf"),
        contentChecksum: z.string(),
        byteSize: z.number().int(),
      })
      .loose()
      .nullable()
      .optional(),
  })
  .loose();
export type DocumentStatusResponse = z.infer<typeof documentStatusResponseSchema>;

export const queryRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(8_000),
    responseInstructions: z.string().trim().min(1).max(8_000).optional(),
  })
  .strict();

export const referenceSchema = z
  .object({
    referenceId: z.string().regex(/^[1-9][0-9]{0,3}$/),
    documentKey: opaqueKeySchema,
  })
  .strict();
export type Reference = z.infer<typeof referenceSchema>;

export const adapterStreamEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      version: z.literal(1),
      type: z.literal("references"),
      references: z.array(referenceSchema).max(100),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("token"),
      delta: z.string().min(1).max(4_096),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("done"),
      finishReason: z.enum(["stop", "no_evidence"]),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("error"),
      code: z.string().min(1).max(100),
      retryable: z.boolean(),
    })
    .strict(),
]);
export type AdapterStreamEvent = z.infer<typeof adapterStreamEventSchema>;

export const readinessSchema = z
  .object({
    status: z.enum(["ready", "not_ready"]),
    apiVersion: z.literal("1"),
    pipelineHash: opaqueKeySchema,
    embedding: z
      .object({
        model: z.string(),
        dimensions: z.number().int(),
        fingerprint: opaqueKeySchema,
      })
      .loose(),
  })
  .loose();
export type Readiness = z.infer<typeof readinessSchema>;

export const adapterErrorResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    code: z.string().min(1).max(100),
    retryable: z.boolean(),
    correlationId: z.uuid(),
  })
  .strict();
