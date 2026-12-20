import { z } from "zod";
import type { KnowledgeBatchDetail, KnowledgeBatchResult } from "./types";

export const knowledgeProcessingStatusSchema = z.enum([
  "uploaded",
  "parsing",
  "awaiting_review",
  "rejected",
  "approved",
  "indexing",
  "ready",
  "parse_failed",
  "index_failed",
  "pending",
  "processing",
  "failed",
  "superseded",
]);
export const knowledgeSourceKindSchema = z.enum(["file", "text", "url", "web"]);
export const knowledgePublicationActionSchema = z.enum(["publish", "unpublish"]);
export const knowledgeReviewStatusSchema = z.enum([
  "parsing",
  "awaiting_review",
  "rejected",
  "approved",
  "parse_failed",
]);

export const knowledgeDetailApiSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: knowledgeSourceKindSchema,
  status: knowledgeProcessingStatusSchema,
  updatedAt: z.string(),
  mimeType: z.string().nullable(),
  byteSize: z.number().nullable(),
  sourceUrl: z.string().nullable(),
  isActive: z.boolean(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  editVersion: z.number(),
  latestRevisionId: z.string().nullable(),
  indexedRevisionId: z.string().nullable(),
  activeRevisionId: z.string().nullable(),
  pendingAction: knowledgePublicationActionSchema.nullable(),
  indexedAt: z.string().nullable(),
  checksum: z.string().nullable(),
  sourceJobId: z.string().nullable(),
  sourceResultId: z.string().nullable(),
  canonicalUrl: z.string().nullable(),
  finalUrl: z.string().nullable(),
  preview: z.object({ mediaType: z.enum(["text/markdown", "text/plain"]), text: z.string() }),
  availableAction: knowledgePublicationActionSchema.nullable(),
  publicationFailure: z.object({ code: z.string(), summary: z.string() }).nullable(),
  reviewAvailable: z.boolean(),
  reviewStatus: knowledgeReviewStatusSchema.nullable(),
  reviewError: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const knowledgeIntakeRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(["file", "text", "url"]),
  status: z.string(),
  updated_at: z.string(),
});

export const knowledgeIntakeResponseSchema = z.object({
  items: z.array(knowledgeIntakeRowSchema),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  totalItems: z.number().optional(),
  totalPages: z.number().optional(),
});

export const knowledgeBatchResultSchema: z.ZodType<KnowledgeBatchResult> = z.object({
  batchId: z.string(),
  files: z.array(
    z.object({
      name: z.string(),
      sourceId: z.string().optional(),
      error: z.string().optional(),
    }),
  ),
});

export const knowledgeTextUploadResultSchema = z.object({
  sourceId: z.string(),
  revisionId: z.string().optional(),
  jobId: z.string(),
  kind: z.literal("text"),
});

export const knowledgeUploadResultSchema = z.union([
  knowledgeBatchResultSchema,
  knowledgeTextUploadResultSchema,
]);

export const knowledgeBatchDetailSchema: z.ZodType<KnowledgeBatchDetail> = z.object({
  batchId: z.string(),
  aggregateStatus: z.string(),
  fileCount: z.number(),
  totalBytes: z.number(),
  files: z.array(
    z.object({
      sourceId: z.string(),
      title: z.string(),
      sourceStatus: z.string(),
      reviewStatus: z.string().nullable(),
      progress: z.number().nullable(),
      error: z.string().nullable(),
    }),
  ),
});

const knowledgeCollectionRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: knowledgeSourceKindSchema,
  status: knowledgeProcessingStatusSchema,
  updated_at: z.string(),
  owner_scope: z.enum(["platform", "institution"]),
  institution_id: z.string().nullable(),
  institution_slug: z.string().nullable(),
  institution_name: z.string().nullable(),
  institution_status: z.enum(["active", "inactive"]).nullable(),
});

export const knowledgeCollectionResponseSchema = z.object({
  items: z.array(knowledgeCollectionRowSchema),
  totalCount: z.number(),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  totalItems: z.number().optional(),
  totalPages: z.number().optional(),
});

export const knowledgeStatusCountsSchema = z.object({
  counts: z
    .object({
      uploaded: z.number().default(0),
      parsing: z.number().default(0),
      awaiting_review: z.number().default(0),
      rejected: z.number().default(0),
      approved: z.number().default(0),
      indexing: z.number().default(0),
      ready: z.number().default(0),
      parse_failed: z.number().default(0),
      index_failed: z.number().default(0),
      pending: z.number().default(0),
      processing: z.number().default(0),
      failed: z.number().default(0),
      superseded: z.number().default(0),
    })
    .loose(),
});

export const knowledgeNewVersionSchema = z.object({ newVersion: z.number() });
export const knowledgeDraftResetSchema = z.object({
  markdown: z.string().nullable(),
  version: z.number(),
});
export const knowledgeApproveResultSchema = z.object({
  revisionId: z.string(),
  editVersion: z.number(),
  jobId: z.string(),
  status: z.literal("indexing"),
  checksum: z.string(),
});
export const knowledgeDraftResultSchema = z.object({
  draftId: z.string(),
  jobId: z.string(),
});
export const knowledgeRetryResultSchema = z.object({ jobId: z.string() });
export const knowledgeReviewErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export const knowledgeParsePreviewSchema = z.object({
  sourceId: z.string(),
  draftId: z.string(),
  title: z.string(),
  mediaType: z.string(),
  reviewStatus: knowledgeReviewStatusSchema,
  sourceStatus: z.string(),
  version: z.number(),
  markdown: z.string().nullable(),
  parserVersion: z.string().nullable(),
  pipelineVersion: z.string().nullable(),
  statistics: z.record(z.string(), z.number()).nullable(),
  warnings: z.array(z.string()),
  error: knowledgeReviewErrorSchema.nullable(),
  approvedAt: z.string().nullable(),
  finalChecksum: z.string().nullable(),
  sourceChecksum: z.string().nullable(),
  indexedRevisionId: z.string().nullable().optional(),
  activeRevisionId: z.string().nullable().optional(),
});
