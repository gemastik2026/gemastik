import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { scrapeJobCreateSchema } from "./job-schema";
import type { ScrapeJobRequestOptions, ScrapeOptions } from "./job-schema";
import type { ScrapeJobState } from "./job-types";
import type {
  ClaimedOwner,
  ClaimedScrapeAttempt,
  LegacyBatchJobOptions,
  ScrapeAttemptNextState,
} from "./worker-types";
import { safeFailureSummary } from "./worker-types";
import type { FirecrawlDiscovery } from "@/lib/firecrawl/contracts";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { IndexedDocument } from "@/lib/lightrag/lifecycle";
import { indexDocumentWithoutServing } from "@/lib/lightrag/lifecycle";

type RpcError = { message?: string; hint?: string; code?: string };
type RpcResult = { data: unknown; error: RpcError | null };

function rpcErrorMessage(error: RpcError | undefined): string {
  if (!error) return "no error payload";
  return [error.message, error.hint, error.code]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" | ")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 240);
}

function rpcCode(error: RpcError | undefined): string {
  if (!error) return "WEB_SCRAPE_RPC_FAILED";
  for (const candidate of [error.message, error.hint, error.code]) {
    const value = typeof candidate === "string" && candidate.length > 0 ? candidate : "";
    if (value === "institution admin required" || value.startsWith("WEB_SCRAPE_")) {
      return value;
    }
  }
  return "WEB_SCRAPE_RPC_FAILED";
}

async function rpcRowsWithDb(
  db: ReturnType<typeof createAdminSupabase>,
  name: string,
  args: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const result = await (
    db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
  )(name, args);
  if (result.error || !Array.isArray(result.data)) {
    throw new Error(rpcCode(result.error as RpcError | undefined));
  }
  return result.data as Array<Record<string, unknown>>;
}

/** Storage owner key for a scraped artifact. There is no global prefix or
 * fallback: the first segment is "platform" for the Platform Space and the
 * institution id otherwise, then the job, then the artifact path. */
export function storageKeyForScrape(input: {
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  jobId: string;
  artifactPath: string;
}): string {
  const prefix = input.ownerScope === "platform" ? "platform" : input.institutionId;
  if (!prefix) throw new Error("WEB_SCRAPE_OWNER_PREFIX_MISSING");
  return `${prefix}/${input.jobId}/${input.artifactPath}`;
}

async function loadOwnerIdentity(
  db: ReturnType<typeof createAdminSupabase>,
  spaceId: string,
): Promise<ClaimedOwner> {
  const { data, error } = await db
    .from("knowledge_spaces")
    .select("owner_scope,institution_id")
    .eq("id", spaceId)
    .maybeSingle();
  if (error || !data) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  const ownerScope: ClaimedOwner["ownerScope"] =
    data.owner_scope === "platform" ? "platform" : "institution";
  const institutionId = ownerScope === "platform" ? null : data.institution_id;
  if (ownerScope === "institution" && !institutionId) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  return {
    spaceId,
    ownerScope,
    institutionId,
    ownerPrefix: ownerScope === "platform" ? "platform" : (institutionId as string),
  };
}

const RETAINED_PLACEHOLDER_SOURCE_URL = "https://retained.example.invalid/";

function isLegacyBatchShape(
  value: unknown,
): value is { legacyBatch: true; urls: string[]; scrape: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "legacyBatch" in value &&
    value.legacyBatch === true
  );
}

function isRetainedRequestShape(value: unknown): value is { options: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "operation" in value &&
    "sourceUrl" in value &&
    "options" in value
  );
}

export function validateRetainedJobOptions(input: {
  operation: "scrape" | "crawl" | "map";
  options: unknown;
}): ScrapeJobRequestOptions | LegacyBatchJobOptions {
  if (isLegacyBatchShape(input.options)) {
    const request = scrapeJobCreateSchema.parse({
      operation: "scrape",
      sourceUrl: RETAINED_PLACEHOLDER_SOURCE_URL,
      options: input.options.scrape,
    });
    return {
      legacyBatch: true,
      urls: input.options.urls,
      scrape: request.options as ScrapeOptions,
    };
  }
  const retainedOptions = isRetainedRequestShape(input.options)
    ? input.options.options
    : input.options;
  const request = scrapeJobCreateSchema.parse({
    operation: input.operation,
    sourceUrl: RETAINED_PLACEHOLDER_SOURCE_URL,
    options: retainedOptions,
  });
  return request.options;
}

function mapAttemptOperation(operation: string): "scrape" | "crawl" | "map" {
  switch (operation) {
    case "scrape":
      return "scrape";
    case "batch_scrape":
    case "crawl":
      return "crawl";
    case "map":
      return "map";
    default:
      throw new Error("WEB_SCRAPE_OPERATION_INVALID");
  }
}

export async function claimNextAttempt(input: {
  workerId: string;
  leaseSeconds: number;
}): Promise<ClaimedScrapeAttempt | null> {
  const db = createAdminSupabase();
  const rows = await rpcRowsWithDb(db, "claim_web_scrape_attempt", {
    worker_id: input.workerId,
    lease_seconds: input.leaseSeconds,
  });
  if (!rows.length) return null;
  const row = rows[0];
  if (!row.job_id) return null;
  const spaceId = row.knowledge_space_id as string;
  if (!spaceId) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  const owner = await loadOwnerIdentity(db, spaceId);
  const { data: job, error: jobError } = await db
    .from("web_scrape_jobs")
    .select("source_url, request_options, cancel_requested_at")
    .eq("knowledge_space_id", spaceId)
    .eq("id", row.job_id as string)
    .single();
  if (jobError) throw jobError;
  const options = validateRetainedJobOptions({
    operation: mapAttemptOperation(row.operation as string),
    options: job.request_options,
  });
  return {
    jobId: row.job_id as string,
    attemptId: row.id as string,
    attempt: typeof row.attempt === "number" ? row.attempt : 1,
    ...owner,
    operation: mapAttemptOperation(row.operation as string),
    sourceUrl: job.source_url,
    requestOptions: options,
    firecrawlJobId: (row.firecrawl_job_id as string | null) ?? null,
    cancelRequestedAt: job.cancel_requested_at ?? null,
    leaseOwner: typeof row.lease_owner === "string" ? row.lease_owner : input.workerId,
    maxAutomaticRetries:
      typeof row.max_automatic_retries === "number" ? row.max_automatic_retries : 5,
  };
}

export async function renewAttemptLease(input: {
  attemptId: string;
  workerId: string;
  leaseSeconds: number;
}): Promise<{ cancelRequestedAt: string | null }> {
  const db = createAdminSupabase();
  const result = await (
    db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
  )("renew_web_scrape_attempt_lease", {
    attempt_id: input.attemptId,
    worker_id: input.workerId,
    lease_seconds: input.leaseSeconds,
  });
  if (result.error) throw new Error(rpcCode(result.error));
  if (result.data === null || result.data === undefined) {
    const { data, error } = await db
      .from("web_scrape_runs")
      .select("lease_owner, lease_expires_at")
      .eq("id", input.attemptId)
      .maybeSingle();
    if (error) throw error;
    const stillOwned =
      data !== null &&
      data.lease_owner === input.workerId &&
      data.lease_expires_at !== null &&
      new Date(data.lease_expires_at).getTime() > Date.now();
    if (!stillOwned) throw new Error("WEB_SCRAPE_LEASE_LOST");
    return { cancelRequestedAt: null };
  }
  return { cancelRequestedAt: result.data as string };
}

function deterministicKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join(":")).digest("hex");
}

type JobPageRef = {
  jobId: string;
  spaceId: string;
  sourceUrl: string;
};

async function upsertJobPage(
  db: ReturnType<typeof createAdminSupabase>,
  ref: JobPageRef,
  input: {
    canonicalUrl: string;
  },
): Promise<{ itemId: string }> {
  const { data, error } = await db
    .from("web_scrape_items")
    .upsert(
      {
        knowledge_space_id: ref.spaceId,
        canonical_url: input.canonicalUrl,
        last_seen_at: new Date().toISOString(),
      } as never,
      { onConflict: "knowledge_space_id,canonical_url" },
    )
    .select("id")
    .single();
  if (error) throw error;
  return { itemId: data.id };
}

type CreateContentResultInput = {
  attempt: ClaimedScrapeAttempt;
  itemId: string;
  canonicalUrl: string;
  finalUrl: string;
  mediaType: string;
  byteSize: number;
  rawChecksum: string;
  normalizedChecksum: string;
  markdown: string;
  markdownExcerpt: string | null;
  links: string[];
  images: string[];
  attributes: Array<Record<string, string>>;
  metadata: Record<string, unknown>;
  availableArtifacts: string[];
};

function contentResultTitle(metadata: unknown, markdown: string): string | null {
  if (metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)) {
    const title = (metadata as Record<string, unknown>).title;
    if (typeof title === "string" && title.trim()) return title.trim().slice(0, 500);
  }
  return markdown.slice(0, 500) || null;
}

async function createContentResult(
  db: ReturnType<typeof createAdminSupabase>,
  input: CreateContentResultInput,
): Promise<{ resultId: string; outcome: "created" | "deduplicated" }> {
  const { attempt, itemId, canonicalUrl } = input;
  const existing = await db
    .from("web_scrape_item_revisions")
    .select("id")
    .eq("knowledge_space_id", attempt.spaceId)
    .eq("job_id", attempt.jobId)
    .eq("canonical_url", canonicalUrl)
    .eq("normalized_checksum", input.normalizedChecksum)
    .in("state", ["indexed", "rejected"] as never)
    .maybeSingle();
  if (!existing.error && existing.data) {
    const superseded = await db
      .from("web_scrape_item_revisions")
      .select("id")
      .eq("knowledge_space_id", attempt.spaceId)
      .eq("job_id", attempt.jobId)
      .eq("canonical_url", canonicalUrl)
      .eq("result_kind", "content")
      .in("state", ["failed", "retrying"] as never)
      .maybeSingle();
    if (!superseded.error && superseded.data) {
      await db
        .from("web_scrape_result_artifacts")
        .delete()
        .eq("knowledge_space_id", attempt.spaceId)
        .eq("result_id", superseded.data.id);
      await db
        .from("web_scrape_item_revisions")
        .delete()
        .eq("knowledge_space_id", attempt.spaceId)
        .eq("id", superseded.data.id);
    }
    await incrementAttemptDeduplicatedCount(db, attempt.spaceId, attempt.attemptId);
    return { resultId: existing.data.id, outcome: "deduplicated" };
  }

  const reopened = await db
    .from("web_scrape_item_revisions")
    .select("id")
    .eq("knowledge_space_id", attempt.spaceId)
    .eq("job_id", attempt.jobId)
    .eq("canonical_url", canonicalUrl)
    .eq("result_kind", "content")
    .in("state", ["failed", "retrying"] as never)
    .maybeSingle();
  if (!reopened.error && reopened.data) {
    await db
      .from("web_scrape_result_artifacts")
      .delete()
      .eq("knowledge_space_id", attempt.spaceId)
      .eq("result_id", reopened.data.id);
    const markdownStorageKey = artifactStorageKey(
      attempt,
      reopened.data.id,
      "markdown",
      input.normalizedChecksum,
    );
    const { error: reopenError } = await db
      .from("web_scrape_item_revisions")
      .update({
        attempt_id: attempt.attemptId,
        run_id: attempt.attemptId,
        item_id: itemId,
        final_url: input.finalUrl,
        media_type: input.mediaType,
        byte_size: input.byteSize,
        raw_checksum: input.rawChecksum,
        normalized_checksum: input.normalizedChecksum,
        original_storage_key: markdownStorageKey,
        normalized_storage_key: markdownStorageKey,
        candidate_workspace_key: deterministicKey("scrape-index", attempt.spaceId, attempt.jobId),
        candidate_document_key: deterministicKey(
          "scrape-result",
          attempt.spaceId,
          attempt.jobId,
          reopened.data.id,
        ),
        result_kind: "content",
        state: "processing",
        title: contentResultTitle(input.metadata, input.markdown),
        description: null,
        links: input.links,
        images: input.images,
        attributes: input.attributes as unknown as Json,
        metadata: input.metadata as Json,
        markdown_excerpt: input.markdownExcerpt,
        available_artifacts: input.availableArtifacts,
        failure_code: null,
        retryable: false,
        updated_at: new Date().toISOString(),
      } as never)
      .eq("knowledge_space_id", attempt.spaceId)
      .eq("id", reopened.data.id);
    if (reopenError) throw reopenError;
    return { resultId: reopened.data.id, outcome: "created" };
  }

  const resultId = randomUUID();
  const markdownStorageKey = artifactStorageKey(
    attempt,
    resultId,
    "markdown",
    input.normalizedChecksum,
  );
  const resultRow = {
    id: resultId,
    knowledge_space_id: attempt.spaceId,
    job_id: attempt.jobId,
    attempt_id: attempt.attemptId,
    item_id: itemId,
    run_id: attempt.attemptId,
    canonical_url: canonicalUrl,
    final_url: input.finalUrl,
    media_type: input.mediaType,
    byte_size: input.byteSize,
    raw_checksum: input.rawChecksum,
    normalized_checksum: input.normalizedChecksum,
    original_storage_key: markdownStorageKey,
    normalized_storage_key: markdownStorageKey,
    candidate_workspace_key: deterministicKey("scrape-index", attempt.spaceId, attempt.jobId),
    candidate_document_key: deterministicKey(
      "scrape-result",
      attempt.spaceId,
      attempt.jobId,
      resultId,
    ),
    result_kind: "content",
    state: "processing",
    title: contentResultTitle(input.metadata, input.markdown),
    description: null,
    links: input.links,
    images: input.images,
    attributes: input.attributes as unknown as Json,
    metadata: input.metadata as Json,
    markdown_excerpt: input.markdownExcerpt,
    available_artifacts: input.availableArtifacts,
    retryable: false,
  };
  const { data: created, error } = await db
    .from("web_scrape_item_revisions")
    .insert(resultRow as never)
    .select("id")
    .single();
  if (error) throw error;
  return { resultId: created.id, outcome: "created" };
}

async function incrementAttemptDeduplicatedCount(
  db: ReturnType<typeof createAdminSupabase>,
  spaceId: string,
  attemptId: string,
): Promise<void> {
  const { data, error } = await db
    .from("web_scrape_runs")
    .select("counts")
    .eq("knowledge_space_id", spaceId)
    .eq("id", attemptId)
    .maybeSingle();
  if (error) throw error;
  const counts = (data?.counts as Record<string, number | undefined> | null) ?? {};
  await db
    .from("web_scrape_runs")
    .update({
      counts: { ...counts, unchanged: (counts.unchanged ?? 0) + 1 },
    } as never)
    .eq("knowledge_space_id", spaceId)
    .eq("id", attemptId);
}

function artifactStorageKey(
  attempt: ClaimedScrapeAttempt,
  resultId: string,
  format: string,
  checksum: string,
): string {
  return storageKeyForScrape({
    ownerScope: attempt.ownerScope,
    institutionId: attempt.institutionId,
    jobId: attempt.jobId,
    artifactPath: `${resultId}/${format}-${checksum}`,
  });
}

async function storeArtifact(
  db: ReturnType<typeof createAdminSupabase>,
  input: {
    attempt: ClaimedScrapeAttempt;
    resultId: string;
    format: "markdown" | "html" | "raw_html" | "screenshot";
    mediaType: string;
    bytes: Uint8Array;
    checksum: string;
  },
): Promise<void> {
  const storageKey = artifactStorageKey(
    input.attempt,
    input.resultId,
    input.format,
    input.checksum,
  );
  const { error: uploadError } = await db.storage
    .from("web-scrape-files")
    .upload(storageKey, input.bytes, { contentType: input.mediaType, upsert: true });
  if (uploadError) throw uploadError;
  const { error } = await db.from("web_scrape_result_artifacts").insert({
    knowledge_space_id: input.attempt.spaceId,
    result_id: input.resultId,
    format: input.format,
    storage_key: storageKey,
    media_type: input.mediaType,
    checksum: input.checksum,
    byte_size: input.bytes.byteLength,
  });
  if (error) throw error;
}

async function transitionResultToNeedsReview(
  db: ReturnType<typeof createAdminSupabase>,
  resultId: string,
  workerId: string,
): Promise<void> {
  const result = await (
    db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
  )("transition_web_scrape_result", {
    result_id: resultId,
    expected_state: "processing",
    next_state: "needs_review",
    worker_id: workerId,
  });
  if (result.error) throw new Error(rpcCode(result.error));
}

async function persistDiscovery(
  db: ReturnType<typeof createAdminSupabase>,
  attempt: ClaimedScrapeAttempt,
  discovery: FirecrawlDiscovery,
): Promise<void> {
  const { itemId } = await upsertJobPage(
    db,
    {
      jobId: attempt.jobId,
      spaceId: attempt.spaceId,
      sourceUrl: attempt.sourceUrl,
    },
    {
      canonicalUrl: discovery.url,
    },
  );
  const { data: existing, error: existingError } = await db
    .from("web_scrape_item_revisions")
    .select("id")
    .eq("knowledge_space_id", attempt.spaceId)
    .eq("job_id", attempt.jobId)
    .eq("canonical_url", discovery.url)
    .eq("result_kind", "discovery")
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) return;
  const { error } = await db.from("web_scrape_item_revisions").insert({
    knowledge_space_id: attempt.spaceId,
    job_id: attempt.jobId,
    attempt_id: attempt.attemptId,
    item_id: itemId,
    run_id: attempt.attemptId,
    canonical_url: discovery.url,
    result_kind: "discovery",
    state: "discovered",
    title: discovery.title ?? null,
    description: discovery.description ?? null,
  } as never);
  if (error) throw error;
}

async function persistSafeFailure(
  db: ReturnType<typeof createAdminSupabase>,
  input: {
    attemptId: string;
    canonicalUrl: string;
    code: string;
    retryable: boolean;
  },
): Promise<void> {
  const { data: attempt, error: attemptError } = await db
    .from("web_scrape_runs")
    .select("job_id, knowledge_space_id")
    .eq("id", input.attemptId)
    .single();
  if (attemptError) throw attemptError;
  const spaceId = attempt.knowledge_space_id;
  if (!spaceId) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  const { data: existing, error: existingError } = await db
    .from("web_scrape_item_revisions")
    .select("id")
    .eq("knowledge_space_id", spaceId)
    .eq("job_id", attempt.job_id)
    .eq("canonical_url", input.canonicalUrl)
    .is("normalized_checksum", null)
    .eq("result_kind", "content")
    .in("state", ["failed", "retrying"] as never)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    const { error } = await db
      .from("web_scrape_item_revisions")
      .update({
        state: "failed",
        failure_code: input.code.slice(0, 100),
        retryable: input.retryable,
      } as never)
      .eq("knowledge_space_id", spaceId)
      .eq("id", existing.id);
    if (error) throw error;
    return;
  }
  const { itemId } = await upsertJobPage(
    db,
    {
      jobId: attempt.job_id,
      spaceId,
      sourceUrl: input.canonicalUrl,
    },
    {
      canonicalUrl: input.canonicalUrl,
    },
  );
  const { error } = await db.from("web_scrape_item_revisions").insert({
    knowledge_space_id: spaceId,
    job_id: attempt.job_id,
    attempt_id: input.attemptId,
    item_id: itemId,
    run_id: input.attemptId,
    canonical_url: input.canonicalUrl,
    result_kind: "content",
    state: "failed",
    failure_code: input.code.slice(0, 100),
    retryable: input.retryable,
  } as never);
  if (error) throw error;
}

export type AttemptDatabase = {
  upsertJobPage(input: { ref: JobPageRef; canonicalUrl: string }): Promise<{ itemId: string }>;
  createContentResult(
    input: CreateContentResultInput,
  ): Promise<{ resultId: string; outcome: "created" | "deduplicated" }>;
  storeArtifact(input: {
    attempt: ClaimedScrapeAttempt;
    resultId: string;
    format: "markdown" | "html" | "raw_html" | "screenshot";
    mediaType: string;
    bytes: Uint8Array;
    checksum: string;
  }): Promise<void>;
  transitionResultToNeedsReview(resultId: string, workerId: string): Promise<void>;
  persistDiscovery(attempt: ClaimedScrapeAttempt, discovery: FirecrawlDiscovery): Promise<void>;
  persistSafeFailure(input: {
    attemptId: string;
    canonicalUrl: string;
    code: string;
    retryable: boolean;
  }): Promise<void>;
  finishAcquisition(jobId: string, input: { nextState: ScrapeAttemptNextState }): Promise<void>;
  setAttemptFirecrawlJobId(attemptId: string, firecrawlJobId: string): Promise<void>;
};

export function createAttemptDatabase(
  db: ReturnType<typeof createAdminSupabase> = createAdminSupabase(),
): AttemptDatabase {
  return {
    upsertJobPage: (input) => upsertJobPage(db, input.ref, input),
    createContentResult: (input) => createContentResult(db, input),
    storeArtifact: (input) => storeArtifact(db, input),
    transitionResultToNeedsReview: (resultId, workerId) =>
      transitionResultToNeedsReview(db, resultId, workerId),
    persistDiscovery: (attempt, discovery) => persistDiscovery(db, attempt, discovery),
    persistSafeFailure: (input) => persistSafeFailure(db, input),
    finishAcquisition: (jobId, input) => finishAcquisition(db, jobId, input),
    setAttemptFirecrawlJobId: (attemptId, firecrawlJobId) =>
      setAttemptFirecrawlJobId(db, attemptId, firecrawlJobId),
  };
}

async function setAttemptFirecrawlJobId(
  db: ReturnType<typeof createAdminSupabase>,
  attemptId: string,
  firecrawlJobId: string,
): Promise<void> {
  const { error } = await db
    .from("web_scrape_runs")
    .update({ firecrawl_job_id: firecrawlJobId } as never)
    .eq("id", attemptId);
  if (error) throw error;
}

type ResultStateCounts = {
  discovered: number;
  acquired: number;
  failed: number;
  needsReview: number;
  indexing: number;
  indexed: number;
  rejected: number;
  inflight: number;
  nonDiscovery: number;
};

function buildResultCounts(
  rows: Array<{ result_kind: string | null; state: string | null }>,
): ResultStateCounts {
  return {
    discovered: rows.filter((r) => r.result_kind === "discovery").length,
    acquired: rows.filter((r) => r.result_kind === "content").length,
    failed: rows.filter((r) => r.state === "failed").length,
    needsReview: rows.filter((r) => r.state === "needs_review").length,
    indexing: rows.filter((r) => r.state === "indexing").length,
    indexed: rows.filter((r) => r.state === "indexed").length,
    rejected: rows.filter((r) => r.state === "rejected").length,
    inflight: rows.filter(
      (r) =>
        r.result_kind === "content" &&
        (r.state === "discovered" || r.state === "processing" || r.state === "retrying"),
    ).length,
    nonDiscovery: rows.filter((r) => r.result_kind !== "discovery" || r.state !== "discovered")
      .length,
  };
}

function deriveJobNextState(
  operation: string,
  oldState: string,
  counts: ResultStateCounts,
): ScrapeJobState {
  let nextState: ScrapeJobState = deriveStateFromCounts(operation, counts);
  if (oldState === "cancelled" || oldState === "completed") {
    nextState = oldState;
  } else if (nextState === "queued" && oldState !== "queued") {
    nextState = oldState as ScrapeJobState;
  }
  return nextState;
}

export function deriveStateFromCounts(
  operation: string,
  counts: ResultStateCounts,
): "queued" | "needs_review" | "indexing" | "purging" | "failed" {
  const unreviewed = counts.acquired - counts.indexed - counts.rejected;
  if (counts.needsReview > 0) return "needs_review";
  if (counts.indexing > 0) return "indexing";
  if (operation === "map") {
    return counts.nonDiscovery === 0 ? "purging" : "queued";
  }
  if (counts.indexed > 0 && unreviewed <= 0) return "purging";
  if (counts.failed > 0 && counts.inflight <= 0) return "failed";
  if (counts.rejected > 0 && counts.rejected === counts.acquired && counts.acquired > 0)
    return "failed";
  return "queued";
}

async function finishAcquisition(
  db: ReturnType<typeof createAdminSupabase>,
  jobId: string,
  input: { nextState: ScrapeAttemptNextState },
): Promise<void> {
  const { data: job, error: jobError } = await db
    .from("web_scrape_jobs")
    .select("operation, state, cancel_requested_at, deleted_at")
    .eq("id", jobId)
    .single();
  if (jobError) throw jobError;
  const cancelled =
    input.nextState === "cancelled" ||
    job.state === "cancelled" ||
    Boolean(job.cancel_requested_at);

  const { data: results, error: resultsError } = await db
    .from("web_scrape_item_revisions")
    .select("result_kind, state")
    .eq("job_id", jobId);
  if (resultsError) throw resultsError;
  const rows = results as Array<{ result_kind: string | null; state: string | null }>;
  const counts = buildResultCounts(rows);
  const nextState: ScrapeJobState = cancelled
    ? "cancelled"
    : deriveJobNextState(job.operation, job.state, counts);

  const isTerminal =
    nextState === "failed" || nextState === "cancelled" || nextState === "completed";
  const { error: updateError } = await db
    .from("web_scrape_jobs")
    .update({
      state: nextState,
      counts: {
        discovered: counts.discovered,
        acquired: counts.acquired,
        failed: counts.failed,
        needsReview: counts.needsReview,
        indexing: counts.indexing,
        indexed: counts.indexed,
        rejected: counts.rejected,
      } as unknown as Json,
      state_changed_at: new Date().toISOString(),
      terminal_at: isTerminal ? new Date().toISOString() : null,
      last_error_code: nextState === "failed" ? "ACQUISITION_FAILED" : null,
      last_error_summary: nextState === "failed" ? safeFailureSummary("ACQUISITION_FAILED") : null,
      updated_at: new Date().toISOString(),
    } as never)
    .eq("id", jobId);
  if (updateError) throw updateError;

  const { data: attempt, error: attemptError } = await db
    .from("web_scrape_runs")
    .select("id")
    .eq("job_id", jobId)
    .order("attempt", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (attemptError) throw attemptError;
  if (attempt) {
    const { error: runError } = await db
      .from("web_scrape_runs")
      .update({
        state: "completed",
        completed_at: new Date().toISOString(),
        lease_owner: null,
        lease_expires_at: null,
        heartbeat_at: null,
      } as never)
      .eq("id", attempt.id);
    if (runError) throw runError;
  }
}

export type ClaimedIndexResult = ClaimedOwner & {
  jobId: string;
  resultId: string;
  canonicalUrl: string;
  normalizedChecksum: string;
  artifactBucket: "web-scrape-files";
  artifactStorageKey: string;
  artifactMediaType: "text/markdown";
  leaseOwner: string;
};

export type ClaimedOptionsPurge = ClaimedOwner & {
  jobId: string;
  leaseOwner: string;
};

export type ExistingIndexedRevision = {
  sourceId: string;
  revisionId: string;
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
};

export type SafeIndexJob = {
  id: string;
  operation: string;
  state: string;
  counts: Record<string, number>;
};

// LightRAG serializes ingestion per workspace. Keep the lease longer than a
// normal PDF indexing run so a transient admission response can be retried
// without another worker taking the same result midway through promotion.
const INDEX_LEASE_SECONDS = 300;
const PURGE_LEASE_SECONDS = 90;

async function rpcVoid(
  db: ReturnType<typeof createAdminSupabase>,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const result = await (
    db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
  )(name, args);
  if (result.error) {
    const error = result.error;
    throw Object.assign(new Error(rpcCode(error)), {
      code: rpcCode(error),
      retryable: rpcCode(error) === "WEB_SCRAPE_RPC_FAILED",
      detail: rpcErrorMessage(error),
    });
  }
}

async function claimNextIndexResultImpl(
  db: ReturnType<typeof createAdminSupabase>,
  workerId: string,
): Promise<ClaimedIndexResult | null> {
  const rows = await rpcRowsWithDb(db, "claim_web_scrape_index_result", {
    worker_id: workerId,
    lease_seconds: INDEX_LEASE_SECONDS,
  });
  if (!rows.length) return null;
  const row = rows[0];
  const spaceId = row.knowledge_space_id as string;
  if (!spaceId) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  const owner = await loadOwnerIdentity(db, spaceId);
  return {
    jobId: row.job_id as string,
    resultId: row.result_id as string,
    ...owner,
    canonicalUrl: row.canonical_url as string,
    normalizedChecksum: row.normalized_checksum as string,
    artifactBucket: "web-scrape-files",
    artifactStorageKey: row.artifact_storage_key as string,
    artifactMediaType: "text/markdown",
    leaseOwner: typeof row.lease_owner === "string" ? row.lease_owner : workerId,
  };
}

async function claimNextOptionsPurgeImpl(
  db: ReturnType<typeof createAdminSupabase>,
  workerId: string,
): Promise<ClaimedOptionsPurge | null> {
  const rows = await rpcRowsWithDb(db, "claim_web_scrape_options_purge", {
    worker_id: workerId,
    lease_seconds: PURGE_LEASE_SECONDS,
  });
  if (!rows.length) return null;
  const row = rows[0];
  const spaceId = row.knowledge_space_id as string;
  if (!spaceId) throw new Error("WEB_SCRAPE_SPACE_INVALID");
  const owner = await loadOwnerIdentity(db, spaceId);
  return {
    jobId: row.id as string,
    ...owner,
    leaseOwner: typeof row.lease_owner === "string" ? row.lease_owner : workerId,
  };
}

async function completeResultIndex(
  db: ReturnType<typeof createAdminSupabase>,
  input: {
    resultId: string;
    workerId: string;
    workspaceKey: string;
    documentKey: string;
    contentChecksum: string;
    pipelineHash: string;
  },
): Promise<void> {
  await rpcVoid(db, "complete_web_scrape_result_index", {
    result_id: input.resultId,
    worker_id: input.workerId,
    p_workspace_key: input.workspaceKey,
    p_document_key: input.documentKey,
    p_content_checksum: input.contentChecksum,
    p_pipeline_hash: input.pipelineHash,
  });
}

async function getSafeJob(
  db: ReturnType<typeof createAdminSupabase>,
  jobId: string,
): Promise<SafeIndexJob | null> {
  const { data, error } = await db
    .from("web_scrape_jobs")
    .select("id, operation, state, counts")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    id: data.id,
    operation: data.operation,
    state: data.state,
    counts: (data.counts && typeof data.counts === "object" ? data.counts : {}) as Record<
      string,
      number
    >,
  };
}

async function findExistingIndexedRevision(
  db: ReturnType<typeof createAdminSupabase>,
  input: {
    spaceId: string;
    canonicalUrl: string;
    normalizedChecksum: string;
  },
): Promise<ExistingIndexedRevision | null> {
  const { data: source, error: sourceError } = await db
    .from("knowledge_sources")
    .select("id, indexed_revision_id")
    .eq("knowledge_space_id", input.spaceId)
    .eq("kind", "web")
    .eq("source_url", input.canonicalUrl)
    .not("indexed_revision_id", "is", null)
    .maybeSingle();
  if (sourceError) throw sourceError;
  if (!source || !source.indexed_revision_id) return null;
  const { data: revision, error: revisionError } = await db
    .from("knowledge_source_revisions")
    .select("content_checksum")
    .eq("knowledge_space_id", input.spaceId)
    .eq("id", source.indexed_revision_id)
    .single();
  if (revisionError) throw revisionError;
  if (revision.content_checksum !== input.normalizedChecksum) return null;
  const { data: doc, error: docError } = await db
    .from("knowledge_indexed_documents")
    .select("workspace_key, document_key, content_checksum, pipeline_hash")
    .eq("knowledge_space_id", input.spaceId)
    .eq("revision_id", source.indexed_revision_id)
    .maybeSingle();
  if (docError) throw docError;
  if (!doc) return null;
  return {
    sourceId: source.id,
    revisionId: source.indexed_revision_id,
    workspaceKey: doc.workspace_key,
    documentKey: doc.document_key,
    contentChecksum: doc.content_checksum,
    pipelineHash: doc.pipeline_hash,
  };
}

async function downloadMarkdown(
  db: ReturnType<typeof createAdminSupabase>,
  input: { bucket: string; storageKey: string },
): Promise<{ bytes: Uint8Array; checksum: string }> {
  const { data, error } = await db.storage.from(input.bucket).download(input.storageKey);
  if (error) {
    throw Object.assign(new Error("WEB_SCRAPE_INDEX_ARTIFACT_UNAVAILABLE"), {
      code: "WEB_SCRAPE_INDEX_ARTIFACT_UNAVAILABLE",
    });
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");
  return { bytes, checksum };
}

async function recomputeIndexedJob(
  db: ReturnType<typeof createAdminSupabase>,
  jobId: string,
): Promise<void> {
  const { data: job, error: jobError } = await db
    .from("web_scrape_jobs")
    .select("operation, state")
    .eq("id", jobId)
    .single();
  if (jobError) throw jobError;

  const { data: rows, error: rowsError } = await db
    .from("web_scrape_item_revisions")
    .select("result_kind, state")
    .eq("job_id", jobId);
  if (rowsError) throw rowsError;
  const list = rows as Array<{ result_kind: string | null; state: string | null }>;
  const counts = buildResultCounts(list);
  const nextState = deriveJobNextState(job.operation, job.state, counts);
  const isTerminal =
    nextState === "failed" || nextState === "cancelled" || nextState === "completed";
  const { error } = await db
    .from("web_scrape_jobs")
    .update({
      state: nextState,
      counts: {
        discovered: counts.discovered,
        acquired: counts.acquired,
        failed: counts.failed,
        needsReview: counts.needsReview,
        indexing: counts.indexing,
        indexed: counts.indexed,
        rejected: counts.rejected,
      } as unknown as Json,
      state_changed_at: new Date().toISOString(),
      terminal_at: isTerminal ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    } as never)
    .eq("id", jobId);
  if (error) throw error;
}

async function markIndexResultFailed(
  db: ReturnType<typeof createAdminSupabase>,
  input: { resultId: string; workerId: string; code: string; retryable: boolean; spaceId: string },
): Promise<void> {
  const { data: result, error: resultError } = await db
    .from("web_scrape_item_revisions")
    .select("job_id")
    .eq("knowledge_space_id", input.spaceId)
    .eq("id", input.resultId)
    .eq("index_lease_owner", input.workerId)
    .maybeSingle();
  if (resultError) throw resultError;
  if (!result) {
    throw Object.assign(new Error("WEB_SCRAPE_INDEX_LEASE_INVALID"), {
      code: "WEB_SCRAPE_INDEX_LEASE_INVALID",
    });
  }
  const { error: updateError } = await db
    .from("web_scrape_item_revisions")
    .update({
      state: "failed",
      failure_code: input.code.slice(0, 100),
      retryable: input.retryable,
      index_lease_owner: null,
      index_lease_expires_at: null,
      updated_at: new Date().toISOString(),
    } as never)
    .eq("knowledge_space_id", input.spaceId)
    .eq("id", input.resultId)
    .eq("index_lease_owner", input.workerId);
  if (updateError) throw updateError;
  await recomputeIndexedJob(db, result.job_id);
}

async function purgeJobOptionsImpl(
  db: ReturnType<typeof createAdminSupabase>,
  jobId: string,
  workerId: string,
): Promise<void> {
  await rpcVoid(db, "purge_web_scrape_job_options", {
    job_id: jobId,
    worker_id: workerId,
  });
}

export type IndexWorkerRepository = {
  claimNextIndexResult(workerId: string): Promise<ClaimedIndexResult | null>;
  claimNextOptionsPurge(workerId: string): Promise<ClaimedOptionsPurge | null>;
  completeResultIndex(input: {
    resultId: string;
    workerId: string;
    workspaceKey: string;
    documentKey: string;
    contentChecksum: string;
    pipelineHash: string;
  }): Promise<void>;
  markIndexResultFailed(input: {
    resultId: string;
    workerId: string;
    code: string;
    retryable: boolean;
    spaceId: string;
  }): Promise<void>;
  getSafeJob(jobId: string): Promise<SafeIndexJob | null>;
  findExistingIndexedRevision(input: {
    spaceId: string;
    canonicalUrl: string;
    normalizedChecksum: string;
  }): Promise<ExistingIndexedRevision | null>;
  purgeJobOptions(jobId: string, workerId: string): Promise<void>;
  downloadMarkdown(input: { bucket: string; storageKey: string }): Promise<{
    bytes: Uint8Array;
    checksum: string;
  }>;
};

export function createIndexWorkerRepository(
  db: ReturnType<typeof createAdminSupabase> = createAdminSupabase(),
): IndexWorkerRepository {
  return {
    claimNextIndexResult: (workerId) => claimNextIndexResultImpl(db, workerId),
    claimNextOptionsPurge: (workerId) => claimNextOptionsPurgeImpl(db, workerId),
    completeResultIndex: (input) => completeResultIndex(db, input),
    markIndexResultFailed: (input) => markIndexResultFailed(db, input),
    getSafeJob: (jobId) => getSafeJob(db, jobId),
    findExistingIndexedRevision: (input) => findExistingIndexedRevision(db, input),
    purgeJobOptions: (jobId, workerId) => purgeJobOptionsImpl(db, jobId, workerId),
    downloadMarkdown: (input) => downloadMarkdown(db, input),
  };
}

export async function claimNextIndexResult(workerId: string): Promise<ClaimedIndexResult | null> {
  return createIndexWorkerRepository().claimNextIndexResult(workerId);
}

export async function claimNextOptionsPurge(workerId: string): Promise<ClaimedOptionsPurge | null> {
  return createIndexWorkerRepository().claimNextOptionsPurge(workerId);
}

export async function purgeJobOptions(jobId: string, workerId: string): Promise<void> {
  await createIndexWorkerRepository().purgeJobOptions(jobId, workerId);
}

export type IndexResultPorts = {
  repository: Pick<IndexWorkerRepository, "completeResultIndex" | "markIndexResultFailed">;
  client: LightRagClient;
  deriveKeys(input: { spaceId: string; jobId: string; resultId: string }): {
    workspaceKey: string;
    documentKey: string;
  };
  downloadMarkdown(input: { bucket: string; storageKey: string }): Promise<{
    bytes: Uint8Array;
    checksum: string;
  }>;
  findExistingIndexedRevision(input: {
    spaceId: string;
    canonicalUrl: string;
    normalizedChecksum: string;
  }): Promise<ExistingIndexedRevision | null>;
};

export async function processIndexResultWork(
  claimed: ClaimedIndexResult,
  ports: IndexResultPorts,
  signal: AbortSignal,
  mutationGeneration?: string,
): Promise<void> {
  const artifact = await ports.downloadMarkdown({
    bucket: claimed.artifactBucket,
    storageKey: claimed.artifactStorageKey,
  });
  const artifactChecksum = createHash("sha256").update(artifact.bytes).digest("hex");
  if (artifactChecksum !== claimed.normalizedChecksum) {
    throw Object.assign(new Error("WEB_SCRAPE_INDEX_ARTIFACT_CHECKSUM"), {
      code: "WEB_SCRAPE_INDEX_ARTIFACT_CHECKSUM",
      retryable: false,
    });
  }
  const existing = await ports.findExistingIndexedRevision({
    spaceId: claimed.spaceId,
    canonicalUrl: claimed.canonicalUrl,
    normalizedChecksum: claimed.normalizedChecksum,
  });
  let indexed: IndexedDocument;
  if (existing) {
    indexed = {
      workspaceKey: existing.workspaceKey,
      documentKey: existing.documentKey,
      contentChecksum: existing.contentChecksum,
      pipelineHash: existing.pipelineHash,
    };
  } else {
    const keys = ports.deriveKeys({
      spaceId: claimed.spaceId,
      jobId: claimed.jobId,
      resultId: claimed.resultId,
    });
    indexed = await indexDocumentWithoutServing({
      client: ports.client,
      workspaceKey: keys.workspaceKey,
      documentKey: keys.documentKey,
      mediaType: claimed.artifactMediaType,
      bytes: artifact.bytes,
      signal,
      mutationGeneration,
    });
  }
  await ports.repository.completeResultIndex({
    resultId: claimed.resultId,
    workerId: claimed.leaseOwner,
    workspaceKey: indexed.workspaceKey,
    documentKey: indexed.documentKey,
    contentChecksum: indexed.contentChecksum,
    pipelineHash: indexed.pipelineHash,
  });
}

export type IndexScrapingDependencies = {
  claimIndexResult?: (workerId: string) => Promise<ClaimedIndexResult | null>;
  claimOptionsPurge?: (workerId: string) => Promise<ClaimedOptionsPurge | null>;
  buildIndexPorts?(claimed: ClaimedIndexResult): Promise<IndexResultPorts>;
  processIndexResult?(claimed: ClaimedIndexResult, signal: AbortSignal): Promise<void>;
  processPurge?(purge: ClaimedOptionsPurge): Promise<void>;
};
