import { z } from "zod";
import { opaqueKeySchema, adapterMediaTypeSchema } from "@/lib/lightrag/contracts";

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

export const parseJobMetadataSchema = z
  .object({
    parseJobKey: opaqueKeySchema,
    filename: z.string().min(1).max(180),
    mediaType: adapterMediaTypeSchema,
    inputChecksum: opaqueKeySchema,
  })
  .strict();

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

export type ParseJobMetadata = z.infer<typeof parseJobMetadataSchema>;
export type ParseJobResponse = z.infer<typeof parseJobResponseSchema>;
export type ParseManifest = z.infer<typeof parseManifestSchema>;
