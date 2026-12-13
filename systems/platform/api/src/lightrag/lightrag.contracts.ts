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

export const retrieveRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(8_000),
    limit: z.number().int().min(1).max(24).default(12),
  })
  .strict();
export type RetrieveRequest = z.infer<typeof retrieveRequestSchema>;

export const retrievedChunkSchema = z
  .object({
    chunkId: z.string().min(1).max(200),
    documentKey: opaqueKeySchema,
    text: z.string().min(1).max(2_400),
    rank: z.number().int().min(0).max(23),
  })
  .strict();
export type RetrievedChunk = z.infer<typeof retrievedChunkSchema>;

export const retrieveResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    chunks: z.array(retrievedChunkSchema).max(24),
    dropped: z.number().int().nonnegative().default(0),
  })
  .strict();
export type RetrieveResponse = z.infer<typeof retrieveResponseSchema>;

const needIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
const targetAliasSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
const evidenceIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);

export const planNeedSchema = z
  .object({
    id: needIdSchema,
    text: z.string().trim().min(1).max(600),
    status: z.enum(["answered", "partial", "conflicting", "missing", "clarify"]),
  })
  .strict();
export const planTargetSchema = z
  .object({
    alias: targetAliasSchema,
    name: z.string().trim().min(1).max(120),
    institution: z.string().trim().min(1).max(120),
    topic: z.string().max(500).default(""),
  })
  .strict();
export const planEvidenceSchema = z
  .object({
    id: evidenceIdSchema,
    needId: needIdSchema,
    target: targetAliasSchema,
    title: z.string().max(200).default(""),
    text: z.string().min(1).max(2_400),
  })
  .strict();
export type PlanEvidence = z.infer<typeof planEvidenceSchema>;
export const planHistoryEntrySchema = z
  .object({
    needId: needIdSchema,
    target: targetAliasSchema,
    query: z.string().min(1).max(600),
  })
  .strict();
export type PlanHistoryEntry = z.infer<typeof planHistoryEntrySchema>;

export const planRequestSchema = z
  .object({
    question: z.string().trim().min(1).max(8_000),
    needs: z.array(planNeedSchema).min(1).max(12),
    targets: z.array(planTargetSchema).min(1).max(12),
    evidence: z.array(planEvidenceSchema).max(60),
    history: z.array(planHistoryEntrySchema).max(40),
    budget: z
      .object({
        remainingRounds: z.number().int().min(0).max(12),
        remainingCalls: z.number().int().min(0).max(64),
        remainingMs: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type PlanRequest = z.infer<typeof planRequestSchema>;
export const planResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    action: z.enum(["search", "finish", "clarify"]),
    searches: z
      .array(
        z
          .object({
            needId: needIdSchema,
            target: targetAliasSchema,
            query: z.string().trim().min(1).max(600),
            basedOnEvidenceIds: z.array(evidenceIdSchema).min(1).max(6),
          })
          .strict(),
      )
      .max(6),
    reason: z.string().max(300).default(""),
  })
  .strict();
export type PlanResponse = z.infer<typeof planResponseSchema>;

export const rerankRequestSchema = z
  .object({
    need: z.object({ id: needIdSchema, text: z.string().trim().min(1).max(600) }).strict(),
    candidates: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-zA-Z0-9:_-]{1,160}$/),
            text: z.string().min(1).max(2_400),
          })
          .strict(),
      )
      .min(1)
      .max(60),
    topK: z.number().int().min(1).max(24).default(8),
  })
  .strict();
export type RerankRequest = z.infer<typeof rerankRequestSchema>;
export const rerankResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    needId: needIdSchema,
    results: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-zA-Z0-9:_-]{1,160}$/),
            score: z.number(),
            rank: z.number().int().min(0).max(59),
          })
          .strict(),
      )
      .max(24),
  })
  .strict();
export type RerankResponse = z.infer<typeof rerankResponseSchema>;

export const synthesizeRequestSchema = z
  .object({
    question: z.string().trim().min(1).max(8_000),
    needs: z
      .array(
        z
          .object({
            id: needIdSchema,
            text: z.string().trim().min(1).max(600),
            status: z.enum(["answered", "partial", "conflicting", "missing", "clarify"]),
          })
          .strict(),
      )
      .min(1)
      .max(12),
    evidence: z
      .array(
        z
          .object({
            id: evidenceIdSchema,
            needIds: z.array(needIdSchema).max(6),
            owner: z.string().trim().min(1).max(120),
            title: z.string().max(200).default(""),
            text: z.string().min(1).max(2_400),
          })
          .strict(),
      )
      .min(1)
      .max(24),
    unresolved: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  })
  .strict();
export type SynthesizeRequest = z.infer<typeof synthesizeRequestSchema>;
export const synthesisClaimSchema = z
  .object({
    text: z.string().trim().min(1).max(800),
    evidenceIds: z.array(evidenceIdSchema).min(1).max(6),
  })
  .strict();
export type SynthesisClaim = z.infer<typeof synthesisClaimSchema>;
export const synthesizeResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    sections: z
      .array(
        z
          .object({
            heading: z.string().max(120).default(""),
            claims: z
              .array(
                z
                  .object({
                    text: z.string().trim().min(1).max(800),
                    evidenceIds: z.array(evidenceIdSchema).min(1).max(6),
                  })
                  .strict(),
              )
              .min(1)
              .max(8),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    limitations: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  })
  .strict();
export type SynthesizeResponse = z.infer<typeof synthesizeResponseSchema>;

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
