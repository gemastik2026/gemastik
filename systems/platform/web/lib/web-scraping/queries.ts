import "server-only";

import { z } from "zod";
import { nullableTextOf, numberOf, recordOf, textOf } from "@/lib/validation";
import { readSearchParam, type SearchParamValue } from "@/lib/management/query";
import { DEFAULT_PAGE_SIZE, pageMeta, parsePageParam } from "@/lib/management/pagination";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { institutionOwnerSchema } from "@/lib/api/schemas";
import { scrapeJobDetailViewSchema } from "./job-schemas";
import {
  isTrustedKnowledgeAuthorizationContext,
  type KnowledgeAuthorizationContext,
} from "@/lib/knowledge/context";
import {
  resolveResourceOwnerFilter,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import type {
  ScrapeJobDetailView,
  ScrapeJobOperation,
  ScrapeJobState,
  ScrapeJobSummary,
} from "./job-types";
import type { ScrapeJobListQuery, ScrapeJobDetailQuery } from "./job-schema";
import { allowedActionsForJob } from "./job-state";

const validScrapeJobOperations = ["scrape", "crawl", "map"] as const;
const validScrapeJobStates = [
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
] as const;

function assertTrustedContext(context: unknown): asserts context is KnowledgeAuthorizationContext {
  if (!isTrustedKnowledgeAuthorizationContext(context)) {
    throw new Error("Knowledge authorization context invalid.");
  }
}

function effectiveScrapeOwnerFilter(
  context: KnowledgeAuthorizationContext,
  requested?: ResourceOwnerFilter,
): ResourceOwnerFilter {
  if (requested && context.management.kind === "platform_admin") return requested;
  return resolveResourceOwnerFilter(context.management);
}

type ScrapeJobApiRow = {
  id: string;
  knowledge_space_id: string;
  operation: ScrapeJobOperation;
  source_url: string;
  state: ScrapeJobState;
  attempt_count: number;
  counts: unknown;
  last_error_code: string | null;
  last_error_summary: string | null;
  options_purged_at: string | null;
  created_at: string;
  updated_at: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  institution_slug: string | null;
  institution_name: string | null;
  institution_status: "active" | "inactive" | null;
};

const scrapeJobApiRowSchema: z.ZodType<ScrapeJobApiRow> = z.object({
  id: z.string(),
  knowledge_space_id: z.string(),
  operation: z.enum(validScrapeJobOperations),
  source_url: z.string(),
  state: z.enum(validScrapeJobStates),
  attempt_count: z.number(),
  counts: z.unknown(),
  last_error_code: z.string().nullable(),
  last_error_summary: z.string().nullable(),
  options_purged_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  owner_scope: z.enum(["platform", "institution"]),
  institution_id: z.string().nullable(),
  institution_slug: z.string().nullable(),
  institution_name: z.string().nullable(),
  institution_status: z.enum(["active", "inactive"]).nullable(),
});
const scrapeJobNumberedCollectionSchema = z.object({
  items: z.array(scrapeJobApiRowSchema),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  totalItems: z.number().optional(),
  totalPages: z.number().optional(),
});
const scrapeJobCursorCollectionSchema = z.object({ items: z.array(scrapeJobApiRowSchema) });
const scrapeJobStateCountsSchema: z.ZodType<Record<ScrapeJobState, number>> = z.object({
  queued: z.number().default(0),
  scraping: z.number().default(0),
  needs_review: z.number().default(0),
  failed: z.number().default(0),
  cancelled: z.number().default(0),
  retrying: z.number().default(0),
  indexing: z.number().default(0),
  purging: z.number().default(0),
  completed: z.number().default(0),
});
const scrapeJobOwnerOptionsSchema = z.object({
  institutions: z.array(institutionOwnerSchema),
});

function scrapeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/scrape-jobs";
  if (!context.contextInstitutionSlug) {
    throw new Error("Knowledge authorization context invalid.");
  }
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/scrape-jobs`;
}

function ownerQueryValue(filter: ResourceOwnerFilter | undefined): string | undefined {
  if (!filter) return undefined;
  if (filter.kind === "platform") return "platform";
  if (filter.kind === "institution") return filter.institutionId;
  return "all";
}

function ownerFromJobRow(row: ScrapeJobApiRow): ResourceOwnerSummary {
  if (row.owner_scope === "platform" && row.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  if (row.owner_scope !== "institution" || !row.institution_id) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: row.institution_id,
    institutionSlug: row.institution_slug,
    institutionName: row.institution_name,
    institutionStatus: row.institution_status,
  };
}

export function parseScrapeJobCollectionQuery(
  input: Record<string, SearchParamValue>,
): ScrapeJobListQuery {
  const operationValue = readSearchParam(input["operation"]);
  const operation = isScrapeJobOperation(operationValue) ? operationValue : null;
  const stateValue = readSearchParam(input["state"]);
  const state = isScrapeJobState(stateValue) ? stateValue : null;
  const search = readSearchParam(input["search"])?.slice(0, 200) ?? null;
  let cursor: string | null = null;
  const rawCursor = readSearchParam(input["cursor"]);
  if (rawCursor) {
    try {
      const [createdAt, id] = decodeCursor(rawCursor);
      cursor =
        z.iso.datetime({ offset: true }).safeParse(createdAt).success &&
        z.uuid().safeParse(id).success
          ? rawCursor
          : null;
    } catch {
      cursor = null;
    }
  }
  return {
    operation,
    state,
    search,
    cursor,
    page: parsePageParam(input["page"]),
    pageSize: DEFAULT_PAGE_SIZE,
    limit: 25,
  };
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}\x00${id}`).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const separator = decoded.indexOf("\x00");
  return [decoded.slice(0, separator), decoded.slice(separator + 1)];
}

function isScrapeJobOperation(value: string | undefined): value is ScrapeJobOperation {
  return typeof value === "string" && validScrapeJobOperations.some((item) => item === value);
}

function isScrapeJobState(value: string | undefined): value is ScrapeJobState {
  return typeof value === "string" && validScrapeJobStates.some((item) => item === value);
}

function scrapeJobOperationOf(value: unknown): ScrapeJobOperation {
  const text = textOf(value);
  if (!isScrapeJobOperation(text)) throw new Error("OPERATION_INVALID");
  return text;
}

function scrapeJobStateOf(value: unknown): ScrapeJobState {
  const text = textOf(value);
  if (!isScrapeJobState(text)) throw new Error("STATE_INVALID");
  return text;
}

function parseCounts(value: unknown) {
  const counts = value && typeof value === "object" && !Array.isArray(value) ? recordOf(value) : {};
  const number = (key: string) => {
    const entry = counts[key];
    return typeof entry === "number" ? entry : 0;
  };
  return {
    discovered: number("discovered"),
    acquired: number("acquired"),
    failed: number("failed"),
    needsReview: number("needsReview"),
    indexing: number("indexing"),
    indexed: number("indexed"),
    rejected: number("rejected"),
  };
}

function mapJobSummary(
  row: Record<string, unknown>,
  owner: ResourceOwnerSummary,
): ScrapeJobSummary {
  const state = scrapeJobStateOf(row["state"]);
  const failureCode = nullableTextOf(row["last_error_code"]);
  return {
    id: textOf(row["id"]),
    operation: scrapeJobOperationOf(row["operation"]),
    sourceUrl: textOf(row["source_url"]),
    state,
    counts: parseCounts(row["counts"]),
    attemptCount: numberOf(row["attempt_count"]),
    allowedActions: allowedActionsForJob(state),
    failure: failureCode
      ? {
          code: failureCode,
          summary: nullableTextOf(row["last_error_summary"]) ?? "",
        }
      : null,
    optionsPurgedAt: nullableTextOf(row["options_purged_at"]),
    owner,
    createdAt: textOf(row["created_at"]),
    updatedAt: textOf(row["updated_at"]),
  };
}

export async function getScrapeJobCollection(input: {
  context: KnowledgeAuthorizationContext;
  ownerFilter?: ResourceOwnerFilter | undefined;
  query: ScrapeJobListQuery;
}): Promise<{
  items: ScrapeJobSummary[];
  nextCursor: string | null;
  previousCursor: string | null;
  page?: number | undefined;
  pageSize?: number | undefined;
  totalItems?: number | undefined;
  totalPages?: number | undefined;
}> {
  assertTrustedContext(input.context);
  const ownerFilter = effectiveScrapeOwnerFilter(input.context, input.ownerFilter);
  const limit = Math.min(Math.max(input.query.limit, 1), 100);
  const pageSize = input.query.pageSize ?? DEFAULT_PAGE_SIZE;
  const params = new URLSearchParams();
  const owner = ownerQueryValue(ownerFilter);
  if (owner) params.set("owner", owner);
  if (input.query.operation) params.set("operation", input.query.operation);
  if (input.query.state) params.set("state", input.query.state);
  if (input.query.search) params.set("search", input.query.search);

  if (input.query.page !== undefined) {
    const numberedParams = new URLSearchParams(params);
    numberedParams.set("mode", "numbered");
    numberedParams.set("page", String(input.query.page ?? 1));
    numberedParams.set("pageSize", String(pageSize));
    const result = await apiServerRequestData(
      `${scrapeApiBasePath(input.context)}/collection?${numberedParams.toString()}`,
      scrapeJobNumberedCollectionSchema,
    );
    if (!result.ok || !result.data) {
      throw new Error("Daftar pekerjaan tidak dapat dimuat.");
    }
    const items = result.data.items.map((row) => mapJobSummary(row, ownerFromJobRow(row)));
    const meta = pageMeta(
      result.data.page ?? input.query.page,
      result.data.pageSize ?? pageSize,
      result.data.totalItems ?? items.length,
    );
    return {
      items: items.slice(0, meta.pageSize),
      nextCursor: null,
      previousCursor: null,
      ...meta,
    };
  }

  if (input.query.cursor) params.set("cursor", input.query.cursor);
  params.set("limit", String(limit + 1));
  const result = await apiServerRequestData(
    `${scrapeApiBasePath(input.context)}/collection?${params.toString()}`,
    scrapeJobCursorCollectionSchema,
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pekerjaan tidak dapat dimuat.");
  }
  const rows = result.data.items.slice(0, limit);
  const hasMore = result.data.items.length > limit;
  const items = rows.map((row) => mapJobSummary(row, ownerFromJobRow(row)));
  return {
    items,
    previousCursor: null,
    nextCursor:
      hasMore && items.length > 0
        ? encodeCursor(
            requiredValue(items[items.length - 1]).createdAt,
            requiredValue(items[items.length - 1]).id,
          )
        : null,
  };
}

export async function getScrapeJobStateCounts(
  context: KnowledgeAuthorizationContext,
  ownerFilter?: ResourceOwnerFilter,
): Promise<Record<ScrapeJobState, number>> {
  assertTrustedContext(context);
  const params = new URLSearchParams();
  const owner = ownerQueryValue(effectiveScrapeOwnerFilter(context, ownerFilter));
  if (owner) params.set("owner", owner);
  const result = await apiServerRequestData(
    `${scrapeApiBasePath(context)}/status-counts?${params.toString()}`,
    z.object({ counts: scrapeJobStateCountsSchema }),
  );
  if (!result.ok || !result.data) {
    throw new Error("Jumlah pekerjaan tidak dapat dimuat.");
  }
  return result.data.counts;
}

export async function getScrapeJobDetail(input: {
  context: KnowledgeAuthorizationContext;
  jobId: string;
  query: ScrapeJobDetailQuery;
}): Promise<ScrapeJobDetailView | null> {
  assertTrustedContext(input.context);
  const jobId = z.uuid().parse(input.jobId);
  const params = new URLSearchParams({
    resultsPage: String(input.query.resultsPage ?? 1),
    discoveriesPage: String(input.query.discoveriesPage ?? 1),
    attemptsPage: String(input.query.attemptsPage ?? 1),
    pageSize: String(DEFAULT_PAGE_SIZE),
  });
  const result = await apiServerRequestData(
    `${scrapeApiBasePath(input.context)}/${encodeURIComponent(jobId)}?${params.toString()}`,
    scrapeJobDetailViewSchema,
  );
  if (result.status === 404) return null;
  if (!result.ok || !result.data) {
    throw new Error("Detail pekerjaan tidak dapat dimuat.");
  }
  return result.data;
}

export async function getScrapeJobOwnerFilterOptions(
  context: KnowledgeAuthorizationContext,
): Promise<ResourceOwnerSummary[]> {
  assertTrustedContext(context);
  if (context.management.kind !== "platform_admin") return [];
  const result = await apiServerRequestData(
    "/api/platform/institutions",
    scrapeJobOwnerOptionsSchema,
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pemilik pekerjaan tidak dapat dimuat.");
  }
  return result.data.institutions
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((institution) => ({
      ownerScope: "institution" as const,
      institutionId: institution.id,
      institutionSlug: institution.slug,
      institutionName: institution.name,
      institutionStatus: institution.status,
    }));
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
