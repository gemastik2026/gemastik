import { z } from "zod";

const operationSchema = z.enum(["scrape", "crawl", "map"]);
export const jobStateSchema = z.enum([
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
const transitionStateSchema = z.enum([
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
  "indexed",
  "rejected",
]);
const publicationActionSchema = z.enum(["publish", "unpublish"]);
const publicationStateSchema = z.enum(["published", "unpublished"]);
const outcomeSchema = z.enum(["success", "failure"]);
const failureCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const portalSchema = z.enum(["platform", "workspace"]);

export type ScrapeJobOperation = z.infer<typeof operationSchema>;
export type ScrapeJobState = z.infer<typeof jobStateSchema>;
export type KnowledgePublicationAction = z.infer<typeof publicationActionSchema>;
export type KnowledgePublicationState = z.infer<typeof publicationStateSchema>;

const eventBase = {
  resourceId: z.uuid(),
  portal: portalSchema.optional(),
  contextInstitutionId: z.uuid().nullable().optional(),
  contextInstitutionSlug: z.string().trim().max(120).nullable().optional(),
  // Kept optional for Knowledge publication callers that are migrated in the
  // LightRAG/global Knowledge task; it is never used as row ownership here.
  institutionId: z.uuid().nullable().optional(),
  outcome: outcomeSchema,
  count: z.number().int().nonnegative().max(1_000_000).optional(),
  durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
  failureCode: failureCodeSchema.optional(),
};

export const webScrapeTelemetryEventSchema = z
  .object({
    ...eventBase,
    operation: operationSchema,
    fromState: transitionStateSchema.optional(),
    toState: transitionStateSchema.optional(),
  })
  .strict();

export const knowledgePublicationTelemetryEventSchema = z
  .object({
    ...eventBase,
    action: publicationActionSchema,
    fromState: publicationStateSchema.optional(),
    toState: publicationStateSchema.optional(),
  })
  .strict();

export type WebScrapeTelemetryEvent = z.infer<typeof webScrapeTelemetryEventSchema>;
export type KnowledgePublicationTelemetryEvent = z.infer<
  typeof knowledgePublicationTelemetryEventSchema
>;
export type ScrapeTelemetryEvent = WebScrapeTelemetryEvent | KnowledgePublicationTelemetryEvent;

export const SCRAPE_AUDIT_ACTIONS = [
  "web_scrape.job_created",
  "web_scrape.job_transitioned",
  "web_scrape.result_reviewed",
  "web_scrape.job_retried",
  "web_scrape.job_cancelled",
  "web_scrape.job_failed",
  "web_scrape.job_deleted",
  "web_scrape.options_purged",
] as const;

export const KNOWLEDGE_AUDIT_ACTIONS = ["knowledge.published", "knowledge.unpublished"] as const;

export type ScrapeAuditAction = (typeof SCRAPE_AUDIT_ACTIONS)[number];
export type KnowledgeAuditAction = (typeof KNOWLEDGE_AUDIT_ACTIONS)[number];
export type ScrapeAuditActionName = ScrapeAuditAction | KnowledgeAuditAction;

export function safeWebScrapeEvent(input: unknown): WebScrapeTelemetryEvent {
  const result = webScrapeTelemetryEventSchema.safeParse(input);
  if (!result.success) throw new Error("UNSAFE_TELEMETRY_FIELD");
  return result.data;
}

export function safeKnowledgePublicationEvent(input: unknown): KnowledgePublicationTelemetryEvent {
  const result = knowledgePublicationTelemetryEventSchema.safeParse(input);
  if (!result.success) throw new Error("UNSAFE_TELEMETRY_FIELD");
  return result.data;
}

const auditMetadataSchema = z.union([
  z
    .object({
      operation: operationSchema,
      fromState: transitionStateSchema.optional(),
      toState: transitionStateSchema.optional(),
      outcome: outcomeSchema,
      count: z.number().int().nonnegative().max(1_000_000).optional(),
      durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
      failureCode: failureCodeSchema.optional(),
      portal: portalSchema.optional(),
      contextInstitutionId: z.uuid().nullable().optional(),
      contextInstitutionSlug: z.string().trim().max(120).nullable().optional(),
    })
    .strict(),
  z
    .object({
      action: publicationActionSchema,
      fromState: publicationStateSchema.optional(),
      toState: publicationStateSchema.optional(),
      outcome: outcomeSchema,
      count: z.number().int().nonnegative().max(1_000_000).optional(),
      durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
      failureCode: failureCodeSchema.optional(),
      portal: portalSchema.optional(),
      contextInstitutionId: z.uuid().nullable().optional(),
      contextInstitutionSlug: z.string().trim().max(120).nullable().optional(),
    })
    .strict(),
]);

/** Allowlisted audit metadata: identifiers are dropped and the remaining
 * fields are validated against a strict schema that rejects unknown keys. */
export function scrapeAuditMetadata(event: ScrapeTelemetryEvent): Record<string, unknown> {
  const rest = Object.fromEntries(
    Object.entries(event).filter(([key]) => key !== "institutionId" && key !== "resourceId"),
  );
  const result = auditMetadataSchema.safeParse(rest);
  if (!result.success) throw new Error("UNSAFE_TELEMETRY_FIELD");
  return result.data;
}

export type ScrapeAuditRecord = {
  action: ScrapeAuditActionName;
  objectType: "web_scrape_job" | "knowledge_source";
  objectId: string;
  result: "success" | "failure";
  metadata: Record<string, unknown>;
};

export function scrapeAuditRecord(input: {
  action: ScrapeAuditActionName;
  objectType: "web_scrape_job" | "knowledge_source";
  event: ScrapeTelemetryEvent;
}): ScrapeAuditRecord {
  return {
    action: input.action,
    objectType: input.objectType,
    objectId: input.event.resourceId,
    result: input.event.outcome,
    metadata: scrapeAuditMetadata(input.event),
  };
}

/** Named Prometheus metric lines derived only from allowlisted event fields. */
export function scrapeMetricLines(
  action: ScrapeAuditActionName,
  event: ScrapeTelemetryEvent,
): string[] {
  const lines: string[] = [];
  const operation = "operation" in event ? event.operation : null;
  const publicationAction = "action" in event ? event.action : null;
  switch (action) {
    case "web_scrape.job_created":
    case "web_scrape.job_transitioned":
    case "web_scrape.job_retried":
    case "web_scrape.job_cancelled":
    case "web_scrape.job_failed":
    case "web_scrape.job_deleted":
      if (operation && event.toState) {
        lines.push(`web_scrape_jobs_total{operation="${operation}",state="${event.toState}"} 1`);
      }
      break;
    case "web_scrape.result_reviewed":
      if (operation && event.toState && event.count !== undefined) {
        lines.push(
          `web_scrape_results_total{operation="${operation}",state="${event.toState}"} ${String(event.count)}`,
        );
      }
      break;
    case "web_scrape.options_purged":
      if (operation) {
        lines.push(
          `web_scrape_purge_retries_total{operation="${operation}"} ${String(event.count ?? 1)}`,
        );
      }
      break;
    case "knowledge.published":
    case "knowledge.unpublished":
      if (publicationAction) {
        lines.push(
          `knowledge_publication_total{action="${publicationAction}",outcome="${event.outcome}"} 1`,
        );
      }
      break;
  }
  if (operation && event.durationMs !== undefined) {
    lines.push(
      `web_scrape_attempt_duration_seconds{operation="${operation}",outcome="${event.outcome}"} ${(event.durationMs / 1000).toFixed(3)}`,
    );
  }
  if (operation && event.fromState) {
    lines.push(`web_scrape_state_duration_seconds{state="${event.fromState}"} 1`);
  }
  return lines;
}

/** Named result-state metric for worker-driven result transitions that have no
 * audit action (indexing results are not user review decisions). */
export function scrapeResultMetricLine(
  operation: ScrapeJobOperation,
  state: "indexed" | "failed",
): string {
  return `web_scrape_results_total{operation="${operation}",state="${state}"} 1`;
}
