import "server-only";

import { createHash } from "node:crypto";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import { parseCursor, readSearchParam, quotePostgrestValue, escapePostgrestLike, type SearchParamValue, type StableCursor } from "@/lib/management/query";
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
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_KNOWLEDGE_SPACE_ID, isTrustedKnowledgeAuthorizationContext, type KnowledgeAuthorizationContext } from "@/lib/knowledge/context";

const validCandidateStates = ["discovered", "fetching", "processing", "ready_for_review", "kept", "discarded", "failed", "retrying", "expired"] as const;
const validConfigStates = ["active", "paused", "disabled"] as const;
const validChangeLabels = ["new", "changed", "unchanged"] as const;
const validRunStates = ["queued", "claimed", "acquiring", "running", "completed", "completed_with_errors", "failed", "cancelled"] as const;
const validScrapeJobOperations = ["scrape", "crawl", "map"] as const;
const validScrapeJobStates = [
  "queued", "scraping", "needs_review", "failed", "cancelled",
  "retrying", "indexing", "purging", "completed",
] as const;

function assertTrustedContext(context: unknown): asserts context is KnowledgeAuthorizationContext {
  if (!isTrustedKnowledgeAuthorizationContext(context)) {
    throw new Error("Knowledge authorization context invalid.");
  }
}

export type ConfigurationQuery = {
  state?: ScrapeConfigState;
  search?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseConfigurationQuery(input: Record<string, SearchParamValue>): ConfigurationQuery {
  const stateValue = readSearchParam(input.state);
  const state = validConfigStates.includes(stateValue as ScrapeConfigState) ? stateValue as ScrapeConfigState : undefined;
  const search = readSearchParam(input.search)?.slice(0, 120);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor ? (z.iso.datetime({ offset: true }).safeParse(cursor.value).success && z.uuid().safeParse(cursor.id).success ? cursor : null) : null;
  } catch { cursor = null; }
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
  const state = stateValue !== undefined && (validRunStates as readonly string[]).includes(stateValue) ? stateValue : undefined;
  const configId = readSearchParam(input.configId);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor ? (z.iso.datetime({ offset: true }).safeParse(cursor.value).success && z.uuid().safeParse(cursor.id).success ? cursor : null) : null;
  } catch { cursor = null; }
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
  const state = validCandidateStates.includes(stateValue as CandidateState) ? stateValue as CandidateState : undefined;
  const changeValue = readSearchParam(input.change);
  const change = changeValue !== undefined && (validChangeLabels as readonly string[]).includes(changeValue) ? changeValue : undefined;
  const mediaValue = readSearchParam(input.media);
  const mediaType = mediaValue && /^[\w-]+\/[\w.+-]+$/.test(mediaValue) ? mediaValue : undefined;
  const configId = readSearchParam(input.configId);
  const runId = readSearchParam(input.runId);
  const domain = readSearchParam(input.domain);
  return { state, change, mediaType, configId, runId, domain, cursor: null, limit: 25 };
}

export function parseScrapeJobCollectionQuery(input: Record<string, SearchParamValue>): ScrapeJobListQuery {
  const operationValue = readSearchParam(input.operation);
  const operation = operationValue !== undefined && (validScrapeJobOperations as readonly string[]).includes(operationValue)
    ? operationValue as ScrapeJobOperation
    : null;
  const stateValue = readSearchParam(input.state);
  const state = stateValue !== undefined && (validScrapeJobStates as readonly string[]).includes(stateValue)
    ? stateValue as ScrapeJobState
    : null;
  const search = readSearchParam(input.search)?.slice(0, 200) ?? null;
  let cursor: string | null = null;
  const rawCursor = readSearchParam(input.cursor);
  if (rawCursor) {
    try {
      const [createdAt, id] = decodeCursor(rawCursor);
      cursor = z.iso.datetime({ offset: true }).safeParse(createdAt).success && z.uuid().safeParse(id).success
        ? rawCursor
        : null;
    } catch { cursor = null; }
  }
  return { operation, state, search, cursor, limit: 25 };
}

const SAFE_JOB_COLUMNS = [
  "id", "knowledge_space_id", "operation", "source_url", "state", "attempt_count",
  "counts", "last_error_code", "last_error_summary", "options_purged_at",
  "reviewed_at", "terminal_at", "created_at", "updated_at",
].join(",");

const SAFE_RUN_COLUMNS = [
  "id", "attempt", "state", "counts", "failure_code", "failure_summary",
  "started_at", "completed_at",
].join(",");

const SAFE_RESULT_COLUMNS = [
  "id", "job_id", "result_kind", "state", "canonical_url", "final_url", "title",
  "description", "media_type", "byte_size", "normalized_checksum",
  "available_artifacts", "retryable", "failure_code", "failed_phase",
  "knowledge_source_id", "created_at", "updated_at",
].join(",");

const SAFE_RESULT_DETAIL_COLUMNS = [
  ...SAFE_RESULT_COLUMNS.split(","),
  "markdown_excerpt", "links", "images", "attributes", "metadata",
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
  "preview", "markdown", "html", "raw_html", "screenshot", "json",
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
  const counts = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const number = (key: string) => typeof counts[key] === "number" ? counts[key] as number : 0;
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

function mapJobSummary(row: Record<string, unknown>): ScrapeJobSummary {
  return {
    id: row.id as string,
    operation: row.operation as ScrapeJobOperation,
    sourceUrl: row.source_url as string,
    state: row.state as ScrapeJobState,
    counts: parseCounts(row.counts),
    attemptCount: row.attempt_count as number,
    allowedActions: allowedActionsForJob(row.state as ScrapeJobState),
    failure: row.last_error_code
      ? { code: row.last_error_code as string, summary: (row.last_error_summary as string | null) ?? "" }
      : null,
    optionsPurgedAt: (row.options_purged_at as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapRunState(state: string): ScrapeAttemptState {
  switch (state) {
    case "queued": return "queued";
    case "claiming":
    case "submitted":
    case "acquiring":
    case "processing": return "scraping";
    case "cancelling": return "cancelled";
    case "completed":
    case "completed_with_errors": return "completed";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    default: return "queued";
  }
}

function mapResultSummary(
  row: Record<string, unknown>,
  links: KnowledgeItemLink[],
): ScrapeResultSummary {
  const kind = row.result_kind as ScrapeResultKind;
  const stored = Array.isArray(row.available_artifacts) ? row.available_artifacts as string[] : [];
  const formats = stored.filter((format) => KNOWN_ARTIFACT_KINDS.has(format)) as ResultArtifactKind[];
  const json: ResultArtifactKind = "json";
  const availableArtifacts = kind === "content" && !formats.includes(json)
    ? [...formats, json]
    : formats;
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
    links: Array.isArray(row.links) ? row.links as string[] : [],
    images: Array.isArray(row.images) ? row.images as string[] : [],
    attributes: Array.isArray(row.attributes) ? row.attributes as Array<Record<string, string>> : [],
    metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? row.metadata as Record<string, string | number | boolean | null>
      : {},
  };
}

async function loadKnowledgeLinksForIds(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  sourceIds: string[],
): Promise<KnowledgeItemLink[]> {
  if (sourceIds.length === 0) return [];
  const { data: sources, error } = await supabase.from("knowledge_sources")
    .select("id,title,serving_state")
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .in("id", sourceIds);
  if (error) throw new Error("Tautan pengetahuan tidak dapat dimuat.");
  const basePath = context.portal === "platform"
    ? "/platform/knowledge"
    : `/workspace/${context.contextInstitutionSlug}/knowledge`;
  return (sources ?? []).map((source) => ({
    sourceId: source.id as string,
    title: source.title as string,
    href: `${basePath}/${source.id}`,
    publicationState: source.serving_state === "serving" ? "published" : "unpublished",
  }));
}

async function loadSafeJob(
  supabase: ReturnType<typeof createAdminSupabase>,
  _context: KnowledgeAuthorizationContext,
  jobId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase.from("web_scrape_jobs")
    .select(SAFE_JOB_COLUMNS)
    .eq("id", jobId)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error("Pekerjaan tidak dapat dimuat.");
  return (data as Record<string, unknown> | null) ?? null;
}

async function loadSafeAttempts(
  supabase: ReturnType<typeof createAdminSupabase>,
  _context: KnowledgeAuthorizationContext,
  jobId: string,
): Promise<ScrapeJobDetailView["attempts"]> {
  const { data, error } = await supabase.from("web_scrape_runs")
    .select(SAFE_RUN_COLUMNS)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("job_id", jobId)
    .order("attempt", { ascending: true });
  if (error) throw new Error("Percobaan tidak dapat dimuat.");
  const rows = (data as unknown as Array<Record<string, unknown>> | null) ?? [];
  return rows.map((row) => ({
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
}

async function loadSafeResults(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  jobId: string,
  cursor: string | null,
): Promise<CursorPage<ScrapeResultSummary>> {
  const limit = 25;
  const plusOne = limit + 1;
  let builder = supabase.from("web_scrape_item_revisions")
    .select(SAFE_RESULT_COLUMNS)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("job_id", jobId);
  if (cursor) {
    const [createdAt, id] = decodeCursor(cursor);
    builder = builder.or(
      `created_at.lt.${quotePostgrestValue(createdAt)},and(created_at.eq.${quotePostgrestValue(createdAt)},id.lt.${quotePostgrestValue(id)})`,
    );
  }
  const { data, error } = await builder
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(plusOne);
  if (error) throw new Error("Hasil tidak dapat dimuat.");
  const rows = ((data as unknown as Array<Record<string, unknown>> | null) ?? []).slice(0, limit);
  const hasMore = ((data as unknown as Array<Record<string, unknown>> | null)?.length ?? 0) > limit;
  const sourceIds = [...new Set(rows.map((row) => row.knowledge_source_id as string | null).filter(Boolean))] as string[];
  const links = await loadKnowledgeLinksForIds(supabase, context, sourceIds);
  const items = rows.map((row) => mapResultSummary(row, links));
  return {
    items,
    nextCursor: hasMore && items.length > 0
      ? encodeCursor(items[items.length - 1].createdAt, items[items.length - 1].id)
      : null,
  };
}

async function loadKnowledgeLinks(
  supabase: ReturnType<typeof createAdminSupabase>,
  context: KnowledgeAuthorizationContext,
  jobId: string,
): Promise<KnowledgeItemLink[]> {
  const { data, error } = await supabase.from("web_scrape_item_revisions")
    .select("knowledge_source_id")
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("job_id", jobId)
    .not("knowledge_source_id", "is", null);
  if (error) throw new Error("Tautan pengetahuan tidak dapat dimuat.");
  const sourceIds = [...new Set((data ?? []).map((row) => row.knowledge_source_id as string | null).filter(Boolean))] as string[];
  return loadKnowledgeLinksForIds(supabase, context, sourceIds);
}

export async function getScrapeJobCollection(input: {
  context: KnowledgeAuthorizationContext;
  query: ScrapeJobListQuery;
}): Promise<CursorPage<ScrapeJobSummary>> {
  assertTrustedContext(input.context);
  const supabase = createAdminSupabase();
  const limit = Math.min(Math.max(input.query.limit, 1), 100);
  const plusOne = limit + 1;
  let builder = supabase.from("web_scrape_jobs")
    .select(SAFE_JOB_COLUMNS)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .is("deleted_at", null);
  if (input.query.operation) builder = builder.eq("operation", input.query.operation);
  if (input.query.state) builder = builder.eq("state", input.query.state);
  if (input.query.search) {
    const pattern = quotePostgrestValue(`%${escapePostgrestLike(input.query.search)}%`);
    builder = builder.ilike("source_url", pattern);
  }
  if (input.query.cursor) {
    const [createdAt, id] = decodeCursor(input.query.cursor);
    builder = builder.or(
      `created_at.lt.${quotePostgrestValue(createdAt)},and(created_at.eq.${quotePostgrestValue(createdAt)},id.lt.${quotePostgrestValue(id)})`,
    );
  }
  const { data, error } = await builder
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(plusOne);
  if (error) throw new Error("Daftar pekerjaan tidak dapat dimuat.");
  const rows = ((data as unknown as Array<Record<string, unknown>> | null) ?? []).slice(0, limit);
  const hasMore = ((data as unknown as Array<Record<string, unknown>> | null)?.length ?? 0) > limit;
  const items = rows.map(mapJobSummary);
  return {
    items,
    nextCursor: hasMore && items.length > 0
      ? encodeCursor(items[items.length - 1].createdAt, items[items.length - 1].id)
      : null,
  };
}

export async function getScrapeJobStateCounts(context: KnowledgeAuthorizationContext): Promise<Record<ScrapeJobState, number>> {
  assertTrustedContext(context);
  void context;
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("web_scrape_jobs")
    .select("state")
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .is("deleted_at", null);
  if (error) throw new Error("Jumlah pekerjaan tidak dapat dimuat.");
  const counts: Record<ScrapeJobState, number> = {
    queued: 0,
    scraping: 0,
    needs_review: 0,
    failed: 0,
    cancelled: 0,
    retrying: 0,
    indexing: 0,
    purging: 0,
    completed: 0,
  };
  for (const row of data ?? []) {
    const state = row.state as ScrapeJobState;
    if (state in counts) counts[state] += 1;
  }
  return counts;
}

export async function getScrapeJobDetail(input: {
  context: KnowledgeAuthorizationContext;
  jobId: string;
  query: ScrapeJobDetailQuery;
}): Promise<ScrapeJobDetailView | null> {
  assertTrustedContext(input.context);
  const supabase = createAdminSupabase();
  const jobId = z.uuid().parse(input.jobId);
  const [job, attempts, results, knowledgeLinks] = await Promise.all([
    loadSafeJob(supabase, input.context, jobId),
    loadSafeAttempts(supabase, input.context, jobId),
    loadSafeResults(supabase, input.context, jobId, input.query.cursor),
    loadKnowledgeLinks(supabase, input.context, jobId),
  ]);
  if (!job) return null;
  return {
    ...mapJobSummary(job),
    attempts,
    results,
    knowledgeLinks,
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
  const { data, error } = await supabase.from("web_scrape_item_revisions")
    .select("id, canonical_url")
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("job_id", z.uuid().parse(jobId))
    .eq("result_kind", "discovery")
    .in("id", resultIds.map((id) => z.uuid().parse(id)));
  if (error) throw new Error("Penemuan tidak dapat dimuat.");
  return ((data as unknown as Array<Record<string, unknown>> | null) ?? []).map((row) => ({ id: row.id as string, canonicalUrl: row.canonical_url as string }));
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
      "p", "br", "strong", "em", "blockquote", "code", "pre",
      "h1", "h2", "h3", "h4", "ul", "ol", "li", "table",
      "thead", "tbody", "tr", "th", "td", "a",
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

  const { data: result, error: resultError } = await supabase.from("web_scrape_item_revisions")
    .select(SAFE_RESULT_DETAIL_COLUMNS)
    .eq("id", resultId)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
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

  let manifest: Record<string, unknown> | null = null;
  for (const format of SAFE_ARTIFACT_FORMATS[input.artifact]) {
    const { data } = await supabase.from("web_scrape_result_artifacts")
      .select("format, storage_key, media_type, checksum, byte_size")
      .eq("result_id", resultId)
      .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
      .eq("format", format)
      .maybeSingle();
    if (data) {
      manifest = data;
      break;
    }
  }
  if (!manifest) return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");

  const storageKey = manifest.storage_key as string;
  if (!storageKey.startsWith(`global/${jobId}/`)) {
    return artifactError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
  }
  const { data: blob, error: storageError } = await supabase.storage.from("web-scrape-files").download(storageKey);
  if (storageError || !blob) return artifactError(502, "WEB_SCRAPE_ARTIFACT_UNAVAILABLE");

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== manifest.checksum || bytes.byteLength !== Number(manifest.byte_size)) {
    return artifactError(500, "WEB_SCRAPE_ARTIFACT_CHECKSUM_MISMATCH");
  }

  const inline = input.artifact === "preview" || input.artifact === "markdown" || input.artifact === "html";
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
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": (manifest.media_type as string) ?? "application/octet-stream",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
