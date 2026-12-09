import "server-only";

import { createHash } from "node:crypto";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import {
  parseCursor,
  readSearchParam,
  type SearchParamValue,
  type StableCursor,
} from "@/lib/management/query";
import { DEFAULT_PAGE_SIZE, pageMeta, parsePageParam } from "@/lib/management/pagination";
import type { ScrapeConfigState, CandidateState } from "./job-types";
import type {
  CursorPage,
  KnowledgeItemLink,
  ResultArtifactKind,
  ScrapeAttemptState,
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
import type { ScrapeJobListQuery, ScrapeJobDetailQuery } from "./job-schema";
import { allowedActionsForJob } from "./job-state";
import { apiServerRequest } from "@/lib/api/server-request";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  isTrustedKnowledgeAuthorizationContext,
  knowledgeOwnerPrefix,
  loadKnowledgeSpaceById,
  type KnowledgeAuthorizationContext,
} from "@/lib/knowledge/context";
import {
  resolveResourceOwnerFilter,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";

const validCandidateStates = [
  "discovered",
  "fetching",
  "processing",
  "ready_for_review",
  "kept",
  "discarded",
  "failed",
  "retrying",
  "expired",
] as const;
const validConfigStates = ["active", "paused", "disabled"] as const;
const validChangeLabels = ["new", "changed", "unchanged"] as const;
const validRunStates = [
  "queued",
  "claimed",
  "acquiring",
  "running",
  "completed",
  "completed_with_errors",
  "failed",
  "cancelled",
] as const;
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

/** Resolves the Space ids the context may manage. Platform admins may manage
 * every Space (or a specific owner when an explicit filter is supplied); an
 * institution admin only its own. Foreign targets are never reachable because
 * the Space filter drops them. */
async function resolveSpaceIds(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  ownerFilter?: ResourceOwnerFilter,
): Promise<string[]> {
  const filter = effectiveScrapeOwnerFilter(context, ownerFilter);
  let request = supabase.from("knowledge_spaces").select("id");
  if (filter.kind === "institution") {
    request = request.eq("owner_scope", "institution").eq("institution_id", filter.institutionId);
  } else if (filter.kind === "platform") {
    request = request.eq("owner_scope", "platform").is("institution_id", null);
  }
  const { data, error } = await request;
  if (error) throw new Error("Ruang pengetahuan tidak dapat dimuat.");
  return (data as Array<{ id: string }>).map((row) => row.id);
}

/** Platform admins may filter by any owner; an institution admin is always
 * constrained to its own institution, so browser-supplied filters never
 * escape the workspace. */
function effectiveScrapeOwnerFilter(
  context: KnowledgeAuthorizationContext,
  requested?: ResourceOwnerFilter,
): ResourceOwnerFilter {
  if (requested && context.management.kind === "platform_admin") return requested;
  return resolveResourceOwnerFilter(context.management);
}

type SpaceOwnerRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionOwnerRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

function ownerFromSpace(
  space: SpaceOwnerRow,
  institutions: Map<string, InstitutionOwnerRow>,
): ResourceOwnerSummary {
  if (space.owner_scope === "platform" && space.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institution = space.institution_id ? institutions.get(space.institution_id) : undefined;
  if (space.owner_scope !== "institution" || !space.institution_id || !institution) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: space.institution_id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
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

async function loadJobOwners(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceIds: string[],
): Promise<Map<string, ResourceOwnerSummary>> {
  const ids = [...new Set(spaceIds)];
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase
    .from("knowledge_spaces")
    .select("id,owner_scope,institution_id")
    .in("id", ids);
  if (error) throw new Error("Label pemilik pekerjaan tidak dapat dimuat.");
  const spaces = data as SpaceOwnerRow[];
  const institutionIds = [
    ...new Set(spaces.flatMap((space) => (space.institution_id ? [space.institution_id] : []))),
  ];
  const institutions = new Map<string, InstitutionOwnerRow>();
  if (institutionIds.length > 0) {
    const { data: institutionRows, error: institutionError } = await supabase
      .from("institutions")
      .select("id,slug,name,status")
      .in("id", institutionIds);
    if (institutionError) throw new Error("Label pemilik pekerjaan tidak dapat dimuat.");
    for (const row of institutionRows as InstitutionOwnerRow[]) {
      institutions.set(row.id, row);
    }
  }
  return new Map(spaces.map((space) => [space.id, ownerFromSpace(space, institutions)]));
}

export type ConfigurationQuery = {
  state?: ScrapeConfigState;
  search?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseConfigurationQuery(
  input: Record<string, SearchParamValue>,
): ConfigurationQuery {
  const stateValue = readSearchParam(input.state);
  const state = validConfigStates.includes(stateValue as ScrapeConfigState)
    ? (stateValue as ScrapeConfigState)
    : undefined;
  const search = readSearchParam(input.search)?.slice(0, 120);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor
      ? z.iso.datetime({ offset: true }).safeParse(cursor.value).success &&
        z.uuid().safeParse(cursor.id).success
        ? cursor
        : null
      : null;
  } catch {
    cursor = null;
  }
  return { state, search, cursor, limit: 25 };
}

export type RunQuery = {
  state?: string;
  configId?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseRunQuery(input: Record<string, SearchParamValue>): RunQuery {
  const stateValue = readSearchParam(input.state);
  const state =
    stateValue !== undefined && (validRunStates as readonly string[]).includes(stateValue)
      ? stateValue
      : undefined;
  const configId = readSearchParam(input.configId);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor
      ? z.iso.datetime({ offset: true }).safeParse(cursor.value).success &&
        z.uuid().safeParse(cursor.id).success
        ? cursor
        : null
      : null;
  } catch {
    cursor = null;
  }
  return { state, configId, cursor, limit: 25 };
}

export type ResultQuery = {
  state?: CandidateState;
  change?: string;
  mediaType?: string;
  configId?: string;
  runId?: string;
  domain?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseResultQuery(input: Record<string, SearchParamValue>): ResultQuery {
  const stateValue = readSearchParam(input.state);
  const state = validCandidateStates.includes(stateValue as CandidateState)
    ? (stateValue as CandidateState)
    : undefined;
  const changeValue = readSearchParam(input.change);
  const change =
    changeValue !== undefined && (validChangeLabels as readonly string[]).includes(changeValue)
      ? changeValue
      : undefined;
  const mediaValue = readSearchParam(input.media);
  const mediaType = mediaValue && /^[\w-]+\/[\w.+-]+$/.test(mediaValue) ? mediaValue : undefined;
  const configId = readSearchParam(input.configId);
  const runId = readSearchParam(input.runId);
  const domain = readSearchParam(input.domain);
  return { state, change, mediaType, configId, runId, domain, cursor: null, limit: 25 };
}

export function parseScrapeJobCollectionQuery(
  input: Record<string, SearchParamValue>,
): ScrapeJobListQuery {
  const operationValue = readSearchParam(input.operation);
  const operation =
    operationValue !== undefined &&
    (validScrapeJobOperations as readonly string[]).includes(operationValue)
      ? (operationValue as ScrapeJobOperation)
      : null;
  const stateValue = readSearchParam(input.state);
  const state =
    stateValue !== undefined && (validScrapeJobStates as readonly string[]).includes(stateValue)
      ? (stateValue as ScrapeJobState)
      : null;
  const search = readSearchParam(input.search)?.slice(0, 200) ?? null;
  let cursor: string | null = null;
  const rawCursor = readSearchParam(input.cursor);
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
    page: parsePageParam(input.page),
    pageSize: DEFAULT_PAGE_SIZE,
    limit: 25,
  };
}

const SAFE_JOB_COLUMNS = [
  "id",
  "knowledge_space_id",
  "operation",
  "source_url",
  "state",
  "attempt_count",
  "counts",
  "last_error_code",
  "last_error_summary",
  "options_purged_at",
  "reviewed_at",
  "terminal_at",
  "created_at",
  "updated_at",
].join(",");

const SAFE_RUN_COLUMNS = [
  "id",
  "attempt",
  "state",
  "counts",
  "failure_code",
  "failure_summary",
  "started_at",
  "completed_at",
].join(",");

const SAFE_RESULT_COLUMNS = [
  "id",
  "job_id",
  "result_kind",
  "state",
  "canonical_url",
  "final_url",
  "title",
  "description",
  "media_type",
  "byte_size",
  "normalized_checksum",
  "available_artifacts",
  "retryable",
  "failure_code",
  "failed_phase",
  "knowledge_source_id",
  "created_at",
  "updated_at",
].join(",");

const SAFE_RESULT_DETAIL_COLUMNS = [
  ...SAFE_RESULT_COLUMNS.split(","),
  "knowledge_space_id",
  "markdown_excerpt",
  "links",
  "images",
  "attributes",
  "metadata",
].join(",");

const SAFE_ARTIFACT_FORMATS: Record<ResultArtifactKind, readonly string[]> = {
  preview: ["html", "markdown"],
  markdown: ["markdown"],
  html: ["html"],
  raw_html: ["raw_html"],
  screenshot: ["screenshot"],
  json: [],
};

const KNOWN_ARTIFACT_KINDS = new Set<string>([
  "preview",
  "markdown",
  "html",
  "raw_html",
  "screenshot",
  "json",
]);

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}\x00${id}`).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const separator = decoded.indexOf("\x00");
  return [decoded.slice(0, separator), decoded.slice(separator + 1)];
}

function parseCounts(value: unknown): ScrapeJobCounts {
  const counts = (
    value && typeof value === "object" && !Array.isArray(value) ? value : {}
  ) as Record<string, unknown>;
  const number = (key: string) => (typeof counts[key] === "number" ? counts[key] : 0);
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
  return {
    id: row.id as string,
    operation: row.operation as ScrapeJobOperation,
    sourceUrl: row.source_url as string,
    state: row.state as ScrapeJobState,
    counts: parseCounts(row.counts),
    attemptCount: row.attempt_count as number,
    allowedActions: allowedActionsForJob(row.state as ScrapeJobState),
    failure: row.last_error_code
      ? {
          code: row.last_error_code as string,
          summary: (row.last_error_summary as string | null) ?? "",
        }
      : null,
    optionsPurgedAt: (row.options_purged_at as string | null) ?? null,
    owner,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapRunState(state: string): ScrapeAttemptState {
  switch (state) {
    case "queued":
      return "queued";
    case "claiming":
    case "submitted":
    case "acquiring":
    case "processing":
      return "scraping";
    case "cancelling":
      return "cancelled";
    case "completed":
    case "completed_with_errors":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "queued";
  }
}

function mapResultSummary(
  row: Record<string, unknown>,
  links: KnowledgeItemLink[],
): ScrapeResultSummary {
  const kind = row.result_kind as ScrapeResultKind;
  const stored = Array.isArray(row.available_artifacts)
    ? (row.available_artifacts as string[])
    : [];
  const formats = stored.filter((format) =>
    KNOWN_ARTIFACT_KINDS.has(format),
  ) as ResultArtifactKind[];
  const json: ResultArtifactKind = "json";
  const availableArtifacts =
    kind === "content" && !formats.includes(json) ? [...formats, json] : formats;
  const sourceId = (row.knowledge_source_id as string | null) ?? null;
  return {
    id: row.id as string,
    kind,
    state: row.state as ScrapeResultState,
    canonicalUrl: row.canonical_url as string,
    finalUrl: (row.final_url as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    mediaType: (row.media_type as string | null) ?? null,
    byteSize: (row.byte_size as number | null) ?? null,
    normalizedChecksum: (row.normalized_checksum as string | null) ?? null,
    availableArtifacts,
    retryable: Boolean(row.retryable),
    failure: row.failure_code
      ? { code: row.failure_code as string, summary: (row.failed_phase as string | null) ?? "" }
      : null,
    knowledgeItem: sourceId ? (links.find((link) => link.sourceId === sourceId) ?? null) : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapResultDetail(row: Record<string, unknown>): ScrapeResultDetail {
  const summary = mapResultSummary(row, []);
  return {
    ...summary,
    markdownExcerpt: (row.markdown_excerpt as string | null) ?? null,
    links: Array.isArray(row.links) ? (row.links as string[]) : [],
    images: Array.isArray(row.images) ? (row.images as string[]) : [],
    attributes: Array.isArray(row.attributes)
      ? (row.attributes as Array<Record<string, string>>)
      : [],
    metadata:
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, string | number | boolean | null>)
        : {},
  };
}

async function loadKnowledgeLinksForIds(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  spaceIds: string[],
  sourceIds: string[],
): Promise<KnowledgeItemLink[]> {
  if (sourceIds.length === 0) return [];
  const { data: sources, error } = await supabase
    .from("knowledge_sources")
    .select("id,title,serving_state")
    .in("knowledge_space_id", spaceIds)
    .in("id", sourceIds);
  if (error) throw new Error("Tautan pengetahuan tidak dapat dimuat.");
  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  return sources.map((source) => ({
    sourceId: source.id,
    title: source.title,
    href: `${basePath}/${source.id}`,
    publicationState: source.serving_state === "serving" ? "published" : "unpublished",
  }));
}

async function loadSafeJob(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceIds: string[],
  jobId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from("web_scrape_jobs")
    .select(SAFE_JOB_COLUMNS)
    .eq("id", jobId)
    .in("knowledge_space_id", spaceIds)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error("Pekerjaan tidak dapat dimuat.");
  return (data as Record<string, unknown> | null) ?? null;
}

function applyRange<T>(builder: T, from: number, to: number): T {
  const ranged = builder as unknown as {
    range?: (from: number, to: number) => T;
    limit: (value: number) => T;
  };
  return typeof ranged.range === "function" ? ranged.range(from, to) : ranged.limit(to - from + 1);
}

async function loadSafeAttempts(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceIds: string[],
  jobId: string,
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<CursorPage<ScrapeJobDetailView["attempts"][number]>> {
  const { count, error: countError } = await supabase
    .from("web_scrape_runs")
    .select("id", { count: "exact", head: true })
    .in("knowledge_space_id", spaceIds)
    .eq("job_id", jobId);
  if (countError) throw new Error("Percobaan tidak dapat dimuat.");
  const totalItems = count ?? 0;
  const effective = pageMeta(page, pageSize, totalItems).page;
  const from = (effective - 1) * pageSize;
  const { data, error } = await applyRange(
    supabase
      .from("web_scrape_runs")
      .select(SAFE_RUN_COLUMNS)
      .in("knowledge_space_id", spaceIds)
      .eq("job_id", jobId)
      .order("attempt", { ascending: true }),
    from,
    from + pageSize - 1,
  );
  if (error) throw new Error("Percobaan tidak dapat dimuat.");
  const rows = (data as unknown as Array<Record<string, unknown>> | null) ?? [];
  const items = rows.map((row) => ({
    id: row.id as string,
    attempt: row.attempt as number,
    state: mapRunState(row.state as string),
    counts: parseCounts(row.counts),
    failure: row.failure_code
      ? { code: row.failure_code as string, summary: (row.failure_summary as string | null) ?? "" }
      : null,
    startedAt: (row.started_at as string | null) ?? null,
    completedAt: (row.completed_at as string | null) ?? null,
  }));
  return {
    items,
    nextCursor: null,
    ...pageMeta(effective, pageSize, totalItems),
  };
}

async function loadSafeResultsPage(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  spaceIds: string[],
  jobId: string,
  kind: ScrapeResultKind,
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<CursorPage<ScrapeResultSummary>> {
  const { count, error: countError } = await supabase
    .from("web_scrape_item_revisions")
    .select("id", { count: "exact", head: true })
    .in("knowledge_space_id", spaceIds)
    .eq("job_id", jobId)
    .eq("result_kind", kind);
  if (countError) throw new Error("Hasil tidak dapat dimuat.");
  const totalItems = count ?? 0;
  const effective = pageMeta(page, pageSize, totalItems).page;
  const from = (effective - 1) * pageSize;
  const { data, error } = await applyRange(
    supabase
      .from("web_scrape_item_revisions")
      .select(SAFE_RESULT_COLUMNS)
      .in("knowledge_space_id", spaceIds)
      .eq("job_id", jobId)
      .eq("result_kind", kind)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }),
    from,
    from + pageSize - 1,
  );
  if (error) throw new Error("Hasil tidak dapat dimuat.");
  const rows = (data as unknown as Array<Record<string, unknown>> | null) ?? [];
  const sourceIds = [
    ...new Set(rows.map((row) => row.knowledge_source_id as string | null).filter(Boolean)),
  ] as string[];
  const links = await loadKnowledgeLinksForIds(supabase, context, spaceIds, sourceIds);
  const items = rows.map((row) => mapResultSummary(row, links));
  return {
    items,
    nextCursor: null,
    ...pageMeta(effective, pageSize, totalItems),
  };
}

async function loadAllDiscoveryResults(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  spaceIds: string[],
  jobId: string,
): Promise<ScrapeResultSummary[]> {
  const chunkSize = 1_000;
  const rows: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += chunkSize) {
    const { data, error } = await applyRange(
      supabase
        .from("web_scrape_item_revisions")
        .select(SAFE_RESULT_COLUMNS)
        .in("knowledge_space_id", spaceIds)
        .eq("job_id", jobId)
        .eq("result_kind", "discovery")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false }),
      offset,
      offset + chunkSize - 1,
    );
    if (error) throw new Error("Penemuan tidak dapat dimuat.");
    const chunk = (data as unknown as Array<Record<string, unknown>> | null) ?? [];
    rows.push(...chunk);
    if (chunk.length < chunkSize) break;
  }
  const sourceIds = [
    ...new Set(rows.map((row) => row.knowledge_source_id as string | null).filter(Boolean)),
  ] as string[];
  const links = await loadKnowledgeLinksForIds(supabase, context, spaceIds, sourceIds);
  return rows.map((row) => mapResultSummary(row, links));
}

async function loadKnowledgeLinksPage(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  spaceIds: string[],
  jobId: string,
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<CursorPage<KnowledgeItemLink>> {
  const { data, error } = await supabase
    .from("web_scrape_item_revisions")
    .select("knowledge_source_id")
    .in("knowledge_space_id", spaceIds)
    .eq("job_id", jobId)
    .not("knowledge_source_id", "is", null);
  if (error) throw new Error("Tautan pengetahuan tidak dapat dimuat.");
  const sourceIds = [
    ...new Set(data.map((row) => row.knowledge_source_id as string | null).filter(Boolean)),
  ] as string[];
  sourceIds.sort();
  const totalItems = sourceIds.length;
  const effective = pageMeta(page, pageSize, totalItems).page;
  const pageSourceIds = sourceIds.slice((effective - 1) * pageSize, effective * pageSize);
  const items = await loadKnowledgeLinksForIds(supabase, context, spaceIds, pageSourceIds);
  return {
    items,
    nextCursor: null,
    ...pageMeta(effective, pageSize, totalItems),
  };
}

export async function getScrapeJobCollection(input: {
  context: KnowledgeAuthorizationContext;
  ownerFilter?: ResourceOwnerFilter;
  query: ScrapeJobListQuery;
}): Promise<CursorPage<ScrapeJobSummary>> {
  assertTrustedContext(input.context);
  const limit = Math.min(Math.max(input.query.limit, 1), 100);
  const pageSize = input.query.pageSize ?? DEFAULT_PAGE_SIZE;
  const params = new URLSearchParams();
  const owner = ownerQueryValue(input.ownerFilter);
  if (owner) params.set("owner", owner);
  if (input.query.operation) params.set("operation", input.query.operation);
  if (input.query.state) params.set("state", input.query.state);
  if (input.query.search) params.set("search", input.query.search);

  if (input.query.page !== undefined) {
    const numberedParams = new URLSearchParams(params);
    numberedParams.set("mode", "numbered");
    numberedParams.set("page", String(input.query.page ?? 1));
    numberedParams.set("pageSize", String(pageSize));
    const result = await apiServerRequest<{
      items: ScrapeJobApiRow[];
      page?: number;
      pageSize?: number;
      totalItems?: number;
      totalPages?: number;
    }>(`${scrapeApiBasePath(input.context)}/collection?${numberedParams.toString()}`);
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
      ...meta,
    };
  }

  if (input.query.cursor) params.set("cursor", input.query.cursor);
  params.set("limit", String(limit + 1));
  const result = await apiServerRequest<{ items: ScrapeJobApiRow[] }>(
    `${scrapeApiBasePath(input.context)}/collection?${params.toString()}`,
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pekerjaan tidak dapat dimuat.");
  }
  const rows = result.data.items.slice(0, limit);
  const hasMore = result.data.items.length > limit;
  const items = rows.map((row) => mapJobSummary(row, ownerFromJobRow(row)));
  return {
    items,
    nextCursor:
      hasMore && items.length > 0
        ? encodeCursor(items[items.length - 1].createdAt, items[items.length - 1].id)
        : null,
  };
}

export async function getScrapeJobStateCounts(
  context: KnowledgeAuthorizationContext,
  ownerFilter?: ResourceOwnerFilter,
): Promise<Record<ScrapeJobState, number>> {
  assertTrustedContext(context);
  const params = new URLSearchParams();
  const owner = ownerQueryValue(ownerFilter);
  if (owner) params.set("owner", owner);
  const result = await apiServerRequest<{ counts: Record<ScrapeJobState, number> }>(
    `${scrapeApiBasePath(context)}/status-counts?${params.toString()}`,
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
  const supabase = createAdminSupabase();
  const jobId = z.uuid().parse(input.jobId);
  const spaceIds = await resolveSpaceIds(supabase, input.context);
  const [job, attempts, results, discoveries, allDiscoveries, knowledgeLinks] = await Promise.all([
    loadSafeJob(supabase, spaceIds, jobId),
    loadSafeAttempts(supabase, spaceIds, jobId, input.query.attemptsPage ?? 1),
    loadSafeResultsPage(
      supabase,
      input.context,
      spaceIds,
      jobId,
      "content",
      input.query.resultsPage ?? 1,
    ),
    loadSafeResultsPage(
      supabase,
      input.context,
      spaceIds,
      jobId,
      "discovery",
      input.query.discoveriesPage ?? 1,
    ),
    loadAllDiscoveryResults(supabase, input.context, spaceIds, jobId),
    loadKnowledgeLinksPage(
      supabase,
      input.context,
      spaceIds,
      jobId,
      input.query.knowledgeLinksPage ?? 1,
    ),
  ]);
  if (!job) return null;
  const owners = await loadJobOwners(
    supabase,
    typeof job.knowledge_space_id === "string" ? [job.knowledge_space_id] : [],
  );
  const owner = owners.get(job.knowledge_space_id as string);
  if (!owner) throw new Error("RESOURCE_OWNER_INVALID");
  return {
    ...mapJobSummary(job, owner),
    attempts: attempts.items,
    attemptsPage: attempts,
    results,
    resultsPage: results,
    discoveries,
    discoveriesPage: discoveries,
    allDiscoveries,
    knowledgeLinks: knowledgeLinks.items,
    knowledgeLinksPage: knowledgeLinks,
    reviewedAt: (job.reviewed_at as string | null) ?? null,
    terminalAt: (job.terminal_at as string | null) ?? null,
  };
}

export async function loadOwnedDiscoveries(
  _context: KnowledgeAuthorizationContext,
  jobId: string,
  resultIds: string[],
): Promise<Array<{ id: string; canonicalUrl: string }>> {
  assertTrustedContext(_context);
  const supabase = createAdminSupabase();
  const spaceIds = await resolveSpaceIds(supabase, _context);
  if (spaceIds.length === 0) return [];
  const { data, error } = await supabase
    .from("web_scrape_item_revisions")
    .select("id, canonical_url")
    .in("knowledge_space_id", spaceIds)
    .eq("job_id", z.uuid().parse(jobId))
    .eq("result_kind", "discovery")
    .in(
      "id",
      resultIds.map((id) => z.uuid().parse(id)),
    );
  if (error) throw new Error("Penemuan tidak dapat dimuat.");
  return ((data as unknown as Array<Record<string, unknown>> | null) ?? []).map((row) => ({
    id: row.id as string,
    canonicalUrl: row.canonical_url as string,
  }));
}

function artifactError(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sanitizePreview(content: string): string {
  return sanitizeHtml(content, {
    allowedTags: [
      "p",
      "br",
      "strong",
      "em",
      "blockquote",
      "code",
      "pre",
      "h1",
      "h2",
      "h3",
      "h4",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "a",
    ],
    allowedAttributes: {},
    allowedSchemes: [],
  });
}

export async function loadResultArtifact(input: {
  context: KnowledgeAuthorizationContext;
  jobId: string;
  resultId: string;
  artifact: ResultArtifactKind;
}): Promise<Response> {
  assertTrustedContext(input.context);
  const supabase = createAdminSupabase();
  const jobId = z.uuid().parse(input.jobId);
  const resultId = z.uuid().parse(input.resultId);
  const spaceIds = await resolveSpaceIds(supabase, input.context);
  if (spaceIds.length === 0) return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");

  const { data: result, error: resultError } = await supabase
    .from("web_scrape_item_revisions")
    .select(SAFE_RESULT_DETAIL_COLUMNS)
    .eq("id", resultId)
    .in("knowledge_space_id", spaceIds)
    .eq("job_id", jobId)
    .maybeSingle();
  const resultRow = result as unknown as Record<string, unknown>;
  if (resultError || !result || resultRow.job_id !== jobId) {
    return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
  }

  if (input.artifact === "json") {
    const detail = mapResultDetail(resultRow);
    return new Response(JSON.stringify(detail), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const resultSpaceId = resultRow.knowledge_space_id as string | null;
  if (!resultSpaceId) return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
  const resultSpace = await loadKnowledgeSpaceById(supabase, resultSpaceId);
  if (!resultSpace) return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
  const ownerPrefix = knowledgeOwnerPrefix(resultSpace);

  let manifest: Record<string, unknown> | null = null;
  for (const format of SAFE_ARTIFACT_FORMATS[input.artifact]) {
    const { data } = await supabase
      .from("web_scrape_result_artifacts")
      .select("format, storage_key, media_type, checksum, byte_size")
      .eq("result_id", resultId)
      .eq("knowledge_space_id", resultSpaceId)
      .eq("format", format)
      .maybeSingle();
    if (data) {
      manifest = data;
      break;
    }
  }
  if (!manifest) return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");

  const storageKey = manifest.storage_key as string;
  if (!storageKey.startsWith(`${ownerPrefix}/${jobId}/`)) {
    return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
  }
  const { data: blob, error: storageError } = await supabase.storage
    .from("web-scrape-files")
    .download(storageKey);
  if (storageError) return artifactError(502, "WEB_SCRAPE_ARTIFACT_UNAVAILABLE");

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== manifest.checksum || bytes.byteLength !== Number(manifest.byte_size)) {
    return artifactError(500, "WEB_SCRAPE_ARTIFACT_CHECKSUM_MISMATCH");
  }

  const inline =
    input.artifact === "preview" || input.artifact === "markdown" || input.artifact === "html";
  if (inline) {
    const mediaType = manifest.media_type as string;
    const sanitized = sanitizePreview(new TextDecoder().decode(bytes));
    const headers: Record<string, string> = {
      "Content-Type": mediaType.includes("html") ? "text/html; charset=utf-8" : mediaType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    };
    if (mediaType.includes("html")) {
      headers["Content-Security-Policy"] = "sandbox; default-src 'none'; img-src 'self' data:";
    }
    return new Response(sanitized, { status: 200, headers });
  }

  const filename = (manifest.storage_key as string).split("/").pop() ?? "artifact";
  const downloadMediaType =
    typeof manifest.media_type === "string" ? manifest.media_type : "application/octet-stream";
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": downloadMediaType,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

/** Owner filter options for the Platform Scrape collection. Returns an empty
 * list for institution admins so the workspace portal never renders an owner
 * filter or selector. */
export async function getScrapeJobOwnerFilterOptions(
  context: KnowledgeAuthorizationContext,
): Promise<ResourceOwnerSummary[]> {
  assertTrustedContext(context);
  if (context.management.kind !== "platform_admin") return [];
  const result = await apiServerRequest<{ institutions: InstitutionOwnerRow[] }>(
    "/api/platform/institutions",
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pemilik pekerjaan tidak dapat dimuat.");
  }
  return result.data.institutions
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((institution) => ({
      ownerScope: "institution",
      institutionId: institution.id,
      institutionSlug: institution.slug,
      institutionName: institution.name,
      institutionStatus: institution.status,
    }));
}
