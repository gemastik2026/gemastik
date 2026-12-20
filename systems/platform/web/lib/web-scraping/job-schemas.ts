import { z } from "zod";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type {
  CursorPage,
  KnowledgeItemLink,
  ResultArtifactKind,
  SafeFailure,
  ScrapeAttemptState,
  ScrapeJobAction,
  ScrapeJobAttemptSummary,
  ScrapeJobCounts,
  ScrapeJobDetailView,
  ScrapeJobOperation,
  ScrapeJobState,
  ScrapeJobSummary,
  ScrapeResultDetail,
  ScrapeResultKind,
  ScrapeResultState,
  ScrapeResultSummary,
} from "./job-types";

const countsSchema: z.ZodType<ScrapeJobCounts> = z.object({
  discovered: z.number(),
  acquired: z.number(),
  failed: z.number(),
  needsReview: z.number(),
  indexing: z.number(),
  indexed: z.number(),
  rejected: z.number(),
});

const ownerSchema: z.ZodType<ResourceOwnerSummary> = z.object({
  ownerScope: z.enum(["platform", "institution"]),
  institutionId: z.string().nullable(),
  institutionSlug: z.string().nullable(),
  institutionName: z.string().nullable(),
  institutionStatus: z.enum(["active", "inactive"]).nullable(),
});

const failureSchema: z.ZodType<SafeFailure> = z.object({ code: z.string(), summary: z.string() });

const artifactKindSchema: z.ZodType<ResultArtifactKind> = z.enum([
  "preview",
  "markdown",
  "html",
  "raw_html",
  "screenshot",
  "json",
]);

const operationSchema: z.ZodType<ScrapeJobOperation> = z.enum(["scrape", "crawl", "map"]);
const jobStateSchema: z.ZodType<ScrapeJobState> = z.enum([
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
]);
const jobActionSchema: z.ZodType<ScrapeJobAction> = z.enum([
  "cancel",
  "review",
  "fail",
  "retry",
  "delete",
  "open_knowledge_items",
]);
const resultKindSchema: z.ZodType<ScrapeResultKind> = z.enum(["content", "discovery"]);
const resultStateSchema: z.ZodType<ScrapeResultState> = z.enum([
  "discovered",
  "processing",
  "needs_review",
  "failed",
  "retrying",
  "indexing",
  "indexed",
  "rejected",
]);
const attemptStateSchema: z.ZodType<ScrapeAttemptState> = z.enum([
  "queued",
  "scraping",
  "retrying",
  "failed",
  "cancelled",
  "completed",
]);

const knowledgeLinkSchema: z.ZodType<KnowledgeItemLink> = z.object({
  sourceId: z.string(),
  title: z.string(),
  href: z.string(),
  publicationState: z.enum(["unpublished", "published"]),
});

const resultSummaryObject = z.object({
  id: z.string(),
  kind: resultKindSchema,
  state: resultStateSchema,
  canonicalUrl: z.string(),
  finalUrl: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  mediaType: z.string().nullable(),
  byteSize: z.number().nullable(),
  normalizedChecksum: z.string().nullable(),
  availableArtifacts: z.array(artifactKindSchema),
  retryable: z.boolean(),
  failure: failureSchema.nullable(),
  knowledgeItem: knowledgeLinkSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const resultSummarySchema: z.ZodType<ScrapeResultSummary> = resultSummaryObject;

const attemptSummarySchema: z.ZodType<ScrapeJobAttemptSummary> = z.object({
  id: z.string(),
  attempt: z.number(),
  state: attemptStateSchema,
  counts: countsSchema,
  failure: failureSchema.nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});

function cursorPageSchema<T>(item: z.ZodType<T>) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
    page: z.number().optional(),
    pageSize: z.number().optional(),
    totalItems: z.number().optional(),
    totalPages: z.number().optional(),
  });
}

const jobSummaryObject = z.object({
  id: z.string(),
  operation: operationSchema,
  sourceUrl: z.string(),
  state: jobStateSchema,
  counts: countsSchema,
  attemptCount: z.number(),
  allowedActions: z.array(jobActionSchema),
  failure: failureSchema.nullable(),
  optionsPurgedAt: z.string().nullable(),
  owner: ownerSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const jobSummarySchema: z.ZodType<ScrapeJobSummary> = jobSummaryObject;

export const scrapeJobDetailViewSchema: z.ZodType<ScrapeJobDetailView> = jobSummaryObject.extend({
  attempts: z.array(attemptSummarySchema),
  attemptsPage: cursorPageSchema(attemptSummarySchema).optional(),
  results: cursorPageSchema(resultSummarySchema),
  resultsPage: cursorPageSchema(resultSummarySchema).optional(),
  discoveries: cursorPageSchema(resultSummarySchema).optional(),
  discoveriesPage: cursorPageSchema(resultSummarySchema).optional(),
  allDiscoveries: z.array(resultSummarySchema).optional(),
  knowledgeLinks: z.array(knowledgeLinkSchema),
  knowledgeLinksPage: cursorPageSchema(knowledgeLinkSchema).optional(),
  reviewedAt: z.string().nullable(),
  terminalAt: z.string().nullable(),
});

export const scrapeJobSummaryPageSchema: z.ZodType<CursorPage<ScrapeJobSummary>> =
  cursorPageSchema(jobSummarySchema);

export const scrapeResultDetailSchema: z.ZodType<ScrapeResultDetail> = resultSummaryObject.extend({
  markdownExcerpt: z.string().nullable(),
  links: z.array(z.string()),
  images: z.array(z.string()),
  attributes: z.array(z.record(z.string(), z.string())),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
