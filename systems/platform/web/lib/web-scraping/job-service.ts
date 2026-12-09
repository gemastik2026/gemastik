import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { appendAuditEvent } from "@/lib/audit/service";
import { stableFailureCode } from "@/lib/audit/sanitize";
import { resourceCacheTags } from "@/lib/resources/cache";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type { Json } from "@/lib/supabase/database.types";
import {
  createWorkspaceKnowledgeContext,
  type KnowledgeAuthorizationContext,
} from "@/lib/knowledge/context";
import { mapSelectionSchema, parseScrapeJobRequest, reviewScrapeResultsSchema } from "./job-schema";
import { validatePublicJobUrl } from "./job-policy";
import type { ScrapeJobDetailView } from "./job-types";
import { createScrapeJobRepository } from "./job-repository";
import { getScrapeJobDetail, loadOwnedDiscoveries } from "./queries";
import {
  safeWebScrapeEvent,
  scrapeAuditRecord,
  scrapeMetricLines,
  type ScrapeAuditActionName,
  type ScrapeTelemetryEvent,
} from "./telemetry";

const uuid = z.uuid();

const EMPTY_DETAIL_QUERY = {
  cursor: null,
  resultId: null,
  artifact: null,
  download: false,
} as const;

function requestChecksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function resolveAdminContext(input: {
  slug?: string;
  actorId: string;
  context?: KnowledgeAuthorizationContext;
}) {
  if (input.context) {
    if (input.context.actorId !== input.actorId)
      return Promise.reject(new Error("institution admin required"));
    return Promise.resolve(input.context);
  }
  const slug = input.slug;
  if (!slug) return Promise.reject(new Error("institution admin required"));
  return requireInstitutionAdmin(slug).then(({ actor, membership }) => {
    if (actor.id !== input.actorId) throw new Error("institution admin required");
    return createWorkspaceKnowledgeContext({ actor, membership }, slug);
  });
}

function logStableMetric(action: ScrapeAuditActionName, event: ScrapeTelemetryEvent): void {
  for (const line of scrapeMetricLines(action, event)) console.info(line);
}

/** Emits the allowlisted audit record and metric lines for a committed
 * lifecycle transition. Audit/metric failure never rolls back the already
 * committed transition; any logged failure is reduced to a stable code. The
 * row is owner-aware: actorKind comes from the verified context and
 * ownerScope/institutionId describe the TARGET resource owner, so a Platform
 * admin operating cross-owner records crossOwner=true against the actual owner
 * (never against browser-supplied claims). */
async function emitScrapeAudit(input: {
  context: KnowledgeAuthorizationContext;
  objectType: "web_scrape_job";
  action: ScrapeAuditActionName;
  event: unknown;
  owner?: ResourceOwnerSummary | null;
}): Promise<void> {
  let event: ScrapeTelemetryEvent;
  try {
    event = safeWebScrapeEvent(input.event);
  } catch (error) {
    const code =
      stableFailureCode((error as { code?: string }).code) ?? "WEB_SCRAPE_TELEMETRY_FAILED";
    console.error(`web-scrape telemetry rejected ${code}`);
    return;
  }
  const record = scrapeAuditRecord({
    action: input.action,
    objectType: input.objectType,
    event,
  });
  const isPlatformActor = input.context.management.kind === "platform_admin";
  const ownerScope: "platform" | "institution" = input.owner
    ? input.owner.ownerScope
    : isPlatformActor
      ? "platform"
      : "institution";
  const institutionId = input.owner
    ? input.owner.ownerScope === "institution"
      ? input.owner.institutionId
      : null
    : isPlatformActor
      ? null
      : input.context.contextInstitutionId;
  try {
    await appendAuditEvent({
      actorId: input.context.actorId,
      actorKind: input.context.management.kind,
      action: record.action,
      objectType: record.objectType,
      objectId: record.objectId,
      result: record.result,
      metadata: {
        ...(record.metadata as Record<string, Json>),
        target_owner_scope: ownerScope,
      },
      ownerScope,
      institutionId,
      cacheTags: resourceCacheTags({
        domain: "scraping",
        ownerScope,
        institutionId,
        resourceId: record.objectId,
      }),
    });
  } catch (error) {
    const code = stableFailureCode((error as { code?: string }).code) ?? "WEB_SCRAPE_AUDIT_FAILED";
    console.error(`web-scrape audit append failed ${code}`);
  }
  logStableMetric(input.action, event);
}

export async function createScrapeJob(input: {
  slug?: string;
  actorId: string;
  context?: KnowledgeAuthorizationContext;
  idempotencyKey: string;
  body: unknown;
}): Promise<ScrapeJobDetailView> {
  const parsed = parseScrapeJobRequest(input.body);
  const context = await resolveAdminContext(input);
  const sourceUrl = (await validatePublicJobUrl(parsed.sourceUrl, { allowedHosts: [] })).toString();
  const canonical = { ...parsed, sourceUrl };
  const repository = createScrapeJobRepository();
  const jobId = await repository.createJob({
    context,
    payload: canonical,
    idempotencyKey: uuid.parse(input.idempotencyKey),
    requestChecksum: requestChecksum(canonical),
  });
  const detail = await getScrapeJobDetail({
    context,
    jobId,
    query: { ...EMPTY_DETAIL_QUERY },
  });
  if (!detail) throw new Error("WEB_SCRAPE_JOB_NOT_FOUND");
  await emitScrapeAudit({
    context,
    objectType: "web_scrape_job",
    action: "web_scrape.job_created",
    owner: detail.owner,
    event: {
      resourceId: jobId,
      portal: context.portal,
      contextInstitutionId: context.contextInstitutionId,
      contextInstitutionSlug: context.contextInstitutionSlug,
      operation: parsed.operation,
      toState: "queued",
      outcome: "success",
    },
  });
  return detail;
}

export async function mutateScrapeJob(input: {
  slug?: string;
  actorId: string;
  context?: KnowledgeAuthorizationContext;
  jobId: string;
  action: "retry" | "cancel" | "fail" | "delete";
  idempotencyKey: string;
}): Promise<ScrapeJobDetailView | null> {
  const context = await resolveAdminContext(input);
  const repository = createScrapeJobRepository();
  const idempotencyKey = uuid.parse(input.idempotencyKey);
  const jobId = uuid.parse(input.jobId);
  const checksum = requestChecksum({ action: input.action, jobId: input.jobId });
  const common = {
    context,
    jobId,
    idempotencyKey,
    requestChecksum: checksum,
  };
  const before = await getScrapeJobDetail({
    context,
    jobId,
    query: { ...EMPTY_DETAIL_QUERY },
  });
  switch (input.action) {
    case "retry":
      await repository.requestRetry(common);
      break;
    case "cancel":
      await repository.requestCancel(common);
      break;
    case "fail":
      await repository.failJob(common);
      break;
    case "delete":
      await repository.deleteJob(common);
      break;
  }
  const detail = await getScrapeJobDetail({
    context,
    jobId,
    query: { ...EMPTY_DETAIL_QUERY },
  });
  const actionToAuditAction: Record<typeof input.action, ScrapeAuditActionName> = {
    retry: "web_scrape.job_retried",
    cancel: "web_scrape.job_cancelled",
    fail: "web_scrape.job_failed",
    delete: "web_scrape.job_deleted",
  };
  const targetState =
    input.action === "retry"
      ? "retrying"
      : input.action === "cancel"
        ? "cancelled"
        : input.action === "fail"
          ? "failed"
          : undefined;
  if (before?.operation) {
    await emitScrapeAudit({
      context,
      objectType: "web_scrape_job",
      action: actionToAuditAction[input.action],
      owner: before.owner,
      event: {
        resourceId: jobId,
        portal: context.portal,
        contextInstitutionId: context.contextInstitutionId,
        contextInstitutionSlug: context.contextInstitutionSlug,
        operation: before.operation,
        ...(targetState ? { toState: targetState } : {}),
        outcome: "success",
      },
    });
  }
  return detail;
}

export async function reviewScrapeJob(input: {
  slug?: string;
  actorId: string;
  context?: KnowledgeAuthorizationContext;
  jobId: string;
  idempotencyKey: string;
  body: unknown;
}): Promise<ScrapeJobDetailView> {
  const parsed = reviewScrapeResultsSchema.parse(input.body);
  const context = await resolveAdminContext(input);
  const repository = createScrapeJobRepository();
  const jobId = await repository.requestReview({
    context,
    jobId: uuid.parse(input.jobId),
    decisions: parsed.decisions.map(({ resultId, decision, checksum }) => ({
      resultId,
      decision,
      checksum,
    })),
    idempotencyKey: uuid.parse(input.idempotencyKey),
    requestChecksum: requestChecksum(parsed),
  });
  const detail = await getScrapeJobDetail({
    context,
    jobId,
    query: { ...EMPTY_DETAIL_QUERY },
  });
  if (!detail) throw new Error("WEB_SCRAPE_JOB_NOT_FOUND");
  const approveCount = parsed.decisions.filter(({ decision }) => decision === "approve").length;
  const rejectCount = parsed.decisions.filter(({ decision }) => decision === "reject").length;
  const emitReview = (toState: "indexed" | "rejected", count: number) =>
    emitScrapeAudit({
      context,
      objectType: "web_scrape_job",
      action: "web_scrape.result_reviewed",
      owner: detail.owner,
      event: {
        resourceId: jobId,
        portal: context.portal,
        contextInstitutionId: context.contextInstitutionId,
        contextInstitutionSlug: context.contextInstitutionSlug,
        operation: detail.operation,
        toState,
        outcome: "success",
        count,
      },
    });
  if (approveCount > 0) await emitReview("indexed", approveCount);
  if (rejectCount > 0) await emitReview("rejected", rejectCount);
  return detail;
}

export async function createScrapeJobsFromMapSelections(input: {
  slug?: string;
  actorId: string;
  context?: KnowledgeAuthorizationContext;
  jobId: string;
  idempotencyKey: string;
  body: unknown;
}): Promise<{ jobs: Array<{ id: string; sourceUrl: string; href: string }> }> {
  const parsed = mapSelectionSchema.parse(input.body);
  const context = await resolveAdminContext(input);
  const repository = createScrapeJobRepository();
  const discoveries = await loadOwnedDiscoveries(context, input.jobId, parsed.resultIds);
  const targets = await Promise.all(
    discoveries.map(async ({ canonicalUrl }) =>
      (await validatePublicJobUrl(canonicalUrl, { allowedHosts: [] })).toString(),
    ),
  );
  const result = await repository.createJobsFromMapSelections({
    context,
    parentJobId: input.jobId,
    targets: [...new Set(targets)],
    idempotencyKey: uuid.parse(input.idempotencyKey),
    requestChecksum: createHash("sha256")
      .update(JSON.stringify({ resultIds: [...parsed.resultIds].sort() }))
      .digest("hex"),
  });
  // The child jobs are created in the parent job's Space, so their owner is the
  // parent's owner. A Platform admin selecting from an institution-owned Map
  // records the actual target owner (crossOwner true), never the context.
  const parentDetail =
    result.jobs.length > 0
      ? await getScrapeJobDetail({
          context,
          jobId: uuid.parse(input.jobId),
          query: { ...EMPTY_DETAIL_QUERY },
        })
      : null;
  const parentOwner = parentDetail?.owner ?? null;
  for (const job of result.jobs) {
    await emitScrapeAudit({
      context,
      objectType: "web_scrape_job",
      action: "web_scrape.job_created",
      owner: parentOwner,
      event: {
        resourceId: job.id,
        portal: context.portal,
        contextInstitutionId: context.contextInstitutionId,
        contextInstitutionSlug: context.contextInstitutionSlug,
        operation: "scrape",
        toState: "queued",
        outcome: "success",
      },
    });
  }
  return result;
}
