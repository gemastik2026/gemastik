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

export const parseJobMetadataSchema = z
  .object({
    parseJobKey: opaqueKeySchema,
    filename: z.string().min(1).max(180),
    mediaType: adapterMediaTypeSchema,
    inputChecksum: opaqueKeySchema,
    parseProfile: z.enum(["knowledge", "chat-fast"]).optional(),
  })
  .strict();
export type ParseJobMetadata = z.infer<typeof parseJobMetadataSchema>;

export const parseJobResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    status: z.enum(["queued", "parsing", "completed", "failed", "deleted"]),
    replayed: z.boolean(),
    failure: z
      .object({
        code: z.enum([
          "INVALID_DOCUMENT",
          "UNSUPPORTED_MEDIA_TYPE",
          "DOCUMENT_LIMIT_EXCEEDED",
          "UNSAFE_OFFICE_DOCUMENT",
          "PARSER_UNAVAILABLE",
          "PROCESSING_TIMEOUT",
          "PROCESSING_FAILED",
          "QUALITY_FLOOR_NOT_MET",
        ]),
        retryable: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ParseJobResponse = z.infer<typeof parseJobResponseSchema>;

const canonicalMediaTypeSchema = z.enum([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export const parseManifestSchema = z
  .object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    parserVersion: z.string().min(1).max(100),
    pipelineVersion: opaqueKeySchema,
    inputChecksum: opaqueKeySchema,
    markdownChecksum: opaqueKeySchema,
    canonicalMediaType: canonicalMediaTypeSchema,
    sectionCount: z.number().int().nonnegative(),
    statistics: z
      .object({
        textLength: z.number().int().nonnegative(),
        headingCount: z.number().int().nonnegative(),
        tableCount: z.number().int().nonnegative(),
        formulaCount: z.number().int().nonnegative(),
        visualDescriptionCount: z.number().int().nonnegative(),
      })
      .strict(),
    artifacts: z
      .object({
        markdown: z.literal("markdown"),
        derivative: z.literal("derivative").nullable(),
      })
      .strict(),
    warnings: z.array(z.string().min(1).max(300)).max(50),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type ParseManifest = z.infer<typeof parseManifestSchema>;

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
export const derivativeInfoSchema = z
  .object({
    mediaType: z.literal("application/pdf"),
    contentChecksum: z.string(),
    byteSize: z.number().int(),
  })
  .strict();
export type DerivativeInfo = z.infer<typeof derivativeInfoSchema>;

export const documentStatusResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    documentKey: opaqueKeySchema,
    status: documentStateSchema,
    contentChecksum: opaqueKeySchema,
    pipelineHash: opaqueKeySchema,
    failure: z
      .object({
        code: z.enum([
          "INVALID_DOCUMENT",
          "UNSUPPORTED_MEDIA_TYPE",
          "DOCUMENT_LIMIT_EXCEEDED",
          "PARSER_UNAVAILABLE",
          "MODEL_UNAVAILABLE",
          "RERANKER_UNAVAILABLE",
          "DATABASE_UNAVAILABLE",
          "PROCESSING_TIMEOUT",
          "PROCESSING_FAILED",
          "UNSAFE_OFFICE_DOCUMENT",
        ]),
        retryable: z.boolean(),
      })
      .strict()
      .nullable(),
    derivative: derivativeInfoSchema.nullable().optional(),
  })
  .strict();

export const queryRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(8000),
    responseInstructions: z.string().trim().min(1).max(8000).optional(),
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
      delta: z.string().min(1).max(4096),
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
      code: z.enum(["QUERY_TIMEOUT", "EMPTY_EVIDENCE", "DEPENDENCY_UNAVAILABLE", "INTERNAL_ERROR"]),
      retryable: z.boolean(),
    })
    .strict(),
]);
export type AdapterStreamEvent = z.infer<typeof adapterStreamEventSchema>;

export const adapterErrorResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    code: z.enum([
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "SIGNATURE_INVALID",
      "SIGNATURE_EXPIRED",
      "NONCE_REPLAY",
      "WORKSPACE_MISMATCH",
      "IDEMPOTENCY_CONFLICT",
      "NOT_FOUND",
      "PAYLOAD_TOO_LARGE",
      "OVERLOADED",
      "DEPENDENCY_UNAVAILABLE",
      "INVALID_DOCUMENT",
      "UNSUPPORTED_MEDIA_TYPE",
      "DOCUMENT_LIMIT_EXCEEDED",
      "PARSER_UNAVAILABLE",
      "MODEL_UNAVAILABLE",
      "RERANKER_UNAVAILABLE",
      "DATABASE_UNAVAILABLE",
      "PROCESSING_TIMEOUT",
      "PROCESSING_FAILED",
      "UNSAFE_OFFICE_DOCUMENT",
    ]),
    retryable: z.boolean(),
    correlationId: z.uuid(),
  })
  .strict();

export const readinessSchema = z
  .object({
    status: z.enum(["ready", "not_ready"]),
    apiVersion: z.literal("1"),
    lightragCommit: z.literal("9a45b64c2ee25b1d806e90db926a8af37480bb16"),
    schemaVersion: z.number().int().min(1),
    pipelineHash: opaqueKeySchema,
    workspace: z
      .object({
        algorithm: z.literal("hmac-sha256-v1"),
        cacheLimit: z.number().int().positive(),
        cacheSize: z.number().int().nonnegative(),
      })
      .strict(),
    storage: z
      .object({
        kv: z.literal("PGKVStorage"),
        vector: z.literal("PGVectorStorage"),
        graph: z.literal("PGGraphStorage"),
        documentStatus: z.literal("PGDocStatusStorage"),
      })
      .strict(),
    models: z
      .object({
        extract: z.string().trim().min(1).max(200),
        query: z.string().trim().min(1).max(200),
        keyword: z.string().trim().min(1).max(200),
        vlm: z.string().trim().min(1).max(200),
        reranker: z.string().trim().min(1).max(200),
      })
      .strict(),
    embedding: z
      .object({
        model: z.literal("bge-m3"),
        dimensions: z.literal(1024),
        prefixPolicy: z.literal("none"),
        fingerprint: opaqueKeySchema,
      })
      .strict(),
    dependencies: z.record(z.string(), z.enum(["healthy", "unhealthy"])),
    queue: z
      .object({
        activeQueries: z.number().int().min(0).max(5),
        waitingQueries: z.number().int().nonnegative(),
        activeIngestions: z.number().int().min(0).max(1),
      })
      .strict(),
  })
  .strict();
