import { createClient } from "@supabase/supabase-js";
import { openSync, writeFileSync, closeSync, existsSync, unlinkSync } from "node:fs";
import { O_EXCL, O_CREAT, O_WRONLY } from "node:constants";
import { createHash } from "node:crypto";
import {
  runWebScrapeCutover,
  setWebScrapeCutoverStore,
  WebScrapeCutoverError,
  type CutoverCommand,
  type CutoverConfig,
  type CutoverIndexedDocument,
  type CutoverItem,
  type CutoverJob,
  type CutoverKnowledgeRevision,
  type CutoverKnowledgeSource,
  type CutoverReport,
  type CutoverRevision,
  type CutoverRun,
  type CutoverStorageObject,
  type WebScrapeCutoverStore,
} from "@/lib/web-scraping/cutover";

const USAGE = `Usage: firecrawl-cutover <command> [--output <path>]

Commands:
  status     Read-only reconciliation counts, leases, and blockers
  prepare    Transactional backfill/deduplication under an advisory lock
  finalize   Read-only verification that the cleanup migration completed

Options:
  --output   Optional absolute file path for the evidence JSON report
`;

function die(message: string): never {
  console.error(message);
  process.exit(64);
}

function parseArgs(): { command: CutoverCommand; output: string | null } {
  const args = process.argv.slice(2);
  let output: string | null = null;
  let command: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output") {
      output = args[index + 1] ?? null;
      index += 1;
    } else if (!command) {
      command = args[index];
    }
  }
  if (!command || !["status", "prepare", "finalize"].includes(command)) {
    die(USAGE);
  }
  return { command: command as CutoverCommand, output };
}

function writeEvidence(path: string | null, report: CutoverReport): void {
  const serialized = JSON.stringify(report, null, 2) + "\n";
  console.log(serialized);
  if (path) {
    if (existsSync(path)) unlinkSync(path);
    const fd = openSync(path, O_EXCL | O_CREAT | O_WRONLY, 0o600);
    writeFileSync(fd, serialized);
    closeSync(fd);
  }
}

if (!process.env.SUPABASE_SECRET_KEY) {
  die("SUPABASE_SECRET_KEY is required");
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY) as Db;

type Db = any;

function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function asNumberMap(value: unknown): Record<string, number> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, number>
    : {};
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function legacySnapshot(value: unknown): Record<string, unknown> | null {
  return asObject(value);
}

async function rpcBoolean(db: Db, name: string): Promise<boolean | null> {
  const result = await (db.rpc as unknown as (name: string) => Promise<{ data: unknown; error: unknown }>)(name);
  if (result.error) return null;
  return result.data === true;
}

async function tableExists(db: Db, table: string): Promise<boolean> {
  const result = await (db as unknown as { from: (t: string) => { select: (c: string) => { limit: (n: number) => Promise<{ error: unknown }> } } })
    .from(table).select("id").limit(1);
  return Boolean(result.error === null);
}

async function rpcExists(db: Db, name: string): Promise<boolean> {
  const result = await (db.rpc as unknown as (name: string) => Promise<{ data: unknown; error: unknown }>)(name);
  if (result.error && typeof result.error === "object") {
    const message = String((result.error as { message?: string }).message ?? "");
    const code = String((result.error as { code?: string }).code ?? "");
    if (code === "PGRST202" || message.includes("could not find the function")) return false;
  }
  return true;
}

function cutoverStore(db: Db): WebScrapeCutoverStore {
  return {
    async acquireAdvisoryLock(): Promise<boolean> {
      // The lock helper ships with the cleanup migration; before that migration
      // is applied a single operator prepares with a best-effort app-level lock.
      const locked = await rpcBoolean(db, "web_scrape_cutover_try_lock");
      if (locked === null) return true;
      return locked;
    },
    async releaseAdvisoryLock(): Promise<void> {
      await rpcBoolean(db, "web_scrape_cutover_unlock");
    },

    async listActiveRuns(): Promise<CutoverRun[]> {
      const { data, error } = await db.from("web_scrape_runs")
        .select("id, institution_id, state")
        .in("state", ["queued", "claiming", "submitted", "acquiring", "processing", "cancelling"]);
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        configId: null,
        configSnapshot: null,
        operation: "scrape",
        trigger: "manual",
        triggerActorId: null,
        state: String(row.state),
        inputUrls: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        counts: {},
        failureCode: null,
        failureSummary: null,
        attempt: 1,
        createdAt: "",
        jobId: null,
      }));
    },

    async listScheduledConfigs(): Promise<CutoverConfig[]> {
      const { data, error } = await db.from("web_scrape_configs")
        .select("id, institution_id, schedule_cron")
        .not("schedule_cron", "is", null);
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        operation: "scrape",
        seedUrls: [],
        scheduleCron: row.schedule_cron ? String(row.schedule_cron) : null,
        state: "active",
        createdBy: "",
        createdAt: "",
      }));
    },

    async listConfigs(): Promise<CutoverConfig[]> {
      const { data, error } = await db.from("web_scrape_configs")
        .select("id, institution_id, operation, seed_urls, schedule_cron, state, created_by, created_at");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        operation: String(row.operation) as CutoverConfig["operation"],
        seedUrls: asStringArray(row.seed_urls),
        scheduleCron: row.schedule_cron ? String(row.schedule_cron) : null,
        state: String(row.state),
        createdBy: String(row.created_by ?? ""),
        createdAt: row.created_at ? String(row.created_at) : "",
      }));
    },

    async listRuns(): Promise<CutoverRun[]> {
      const legacy = await db.from("web_scrape_runs")
        .select("id, institution_id, config_id, config_snapshot, operation, trigger, trigger_actor_id, state, input_urls, lease_owner, lease_expires_at, counts, failure_code, failure_summary, attempt, created_at, job_id")
        .order("created_at", { ascending: true });
      const mapRow = (row: Record<string, unknown>): CutoverRun => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        configId: row.config_id ? String(row.config_id) : null,
        configSnapshot: legacySnapshot(row.config_snapshot),
        operation: String(row.operation) as CutoverRun["operation"],
        trigger: String(row.trigger),
        triggerActorId: row.trigger_actor_id ? String(row.trigger_actor_id) : null,
        state: String(row.state),
        inputUrls: Array.isArray(row.input_urls) ? asStringArray(row.input_urls) : null,
        leaseOwner: row.lease_owner ? String(row.lease_owner) : null,
        leaseExpiresAt: row.lease_expires_at ? String(row.lease_expires_at) : null,
        counts: asNumberMap(row.counts),
        failureCode: row.failure_code ? String(row.failure_code) : null,
        failureSummary: row.failure_summary ? String(row.failure_summary) : null,
        attempt: typeof row.attempt === "number" ? row.attempt : 1,
        createdAt: row.created_at ? String(row.created_at) : "",
        jobId: row.job_id ? String(row.job_id) : null,
      });
      if (legacy.error) {
        // Post-cleanup: the legacy configuration columns are gone.
        const { data, error } = await db.from("web_scrape_runs")
          .select("id, institution_id, operation, trigger, trigger_actor_id, state, lease_owner, lease_expires_at, counts, failure_code, failure_summary, attempt, created_at, job_id")
          .order("created_at", { ascending: true });
        if (error) throw error;
        return asRows(data).map((row) => ({ ...mapRow(row), configId: null, configSnapshot: null, inputUrls: null }));
      }
      return asRows(legacy.data).map(mapRow);
    },

    async listItems(): Promise<CutoverItem[]> {
      const { data, error } = await db.from("web_scrape_items")
        .select("id, institution_id, config_id, canonical_url, created_at");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        configId: String(row.config_id ?? ""),
        canonicalUrl: String(row.canonical_url),
        createdAt: row.created_at ? String(row.created_at) : "",
      }));
    },

    async listRevisions(): Promise<CutoverRevision[]> {
      const { data, error } = await db.from("web_scrape_item_revisions")
        .select("id, institution_id, item_id, run_id, canonical_url, state, raw_checksum, normalized_checksum, original_storage_key, normalized_storage_key, promoted_revision_id, knowledge_source_id, job_id, created_at");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        itemId: String(row.item_id),
        runId: String(row.run_id),
        canonicalUrl: String(row.canonical_url),
        state: String(row.state),
        rawChecksum: row.raw_checksum ? String(row.raw_checksum) : null,
        normalizedChecksum: row.normalized_checksum ? String(row.normalized_checksum) : null,
        originalStorageKey: row.original_storage_key ? String(row.original_storage_key) : null,
        normalizedStorageKey: row.normalized_storage_key ? String(row.normalized_storage_key) : null,
        promotedRevisionId: row.promoted_revision_id ? String(row.promoted_revision_id) : null,
        knowledgeSourceId: row.knowledge_source_id ? String(row.knowledge_source_id) : null,
        jobId: row.job_id ? String(row.job_id) : null,
        createdAt: row.created_at ? String(row.created_at) : "",
      }));
    },

    async listJobs(): Promise<CutoverJob[]> {
      const { data, error } = await db.from("web_scrape_jobs")
        .select("id, institution_id, created_by, operation, source_url, state, request_options, options_purged_at, attempt_count");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        createdBy: String(row.created_by ?? ""),
        operation: String(row.operation) as CutoverJob["operation"],
        sourceUrl: String(row.source_url),
        state: String(row.state) as CutoverJob["state"],
        requestOptions: asObject(row.request_options),
        optionsPurgedAt: row.options_purged_at ? String(row.options_purged_at) : null,
        attemptCount: typeof row.attempt_count === "number" ? row.attempt_count : 0,
      }));
    },

    async listKnowledgeSources(): Promise<CutoverKnowledgeSource[]> {
      const { data, error } = await db.from("knowledge_sources")
        .select("id, institution_id, kind, source_url, status, content_text, active_revision_id, indexed_revision_id, serving_state");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        kind: String(row.kind),
        sourceUrl: row.source_url ? String(row.source_url) : "",
        status: row.status ? String(row.status) : "",
        contentText: row.content_text ? String(row.content_text) : null,
        activeRevisionId: row.active_revision_id ? String(row.active_revision_id) : null,
        indexedRevisionId: row.indexed_revision_id ? String(row.indexed_revision_id) : null,
        servingState: row.serving_state ? String(row.serving_state) : null,
      }));
    },

    async listKnowledgeRevisions(): Promise<CutoverKnowledgeRevision[]> {
      const { data, error } = await db.from("knowledge_source_revisions")
        .select("id, institution_id, source_id, status, serving_state, content_checksum");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        sourceId: String(row.source_id),
        status: row.status ? String(row.status) : "",
        servingState: row.serving_state ? String(row.serving_state) : null,
        contentChecksum: row.content_checksum ? String(row.content_checksum) : null,
      }));
    },

    async listIndexedDocuments(): Promise<CutoverIndexedDocument[]> {
      const { data, error } = await db.from("knowledge_indexed_documents")
        .select("id, institution_id, source_id, revision_id, content_checksum, artifact_bucket, artifact_storage_key, artifact_media_type, artifact_checksum");
      if (error) throw error;
      return asRows(data).map((row) => ({
        id: String(row.id),
        institutionId: String(row.institution_id),
        sourceId: String(row.source_id),
        revisionId: String(row.revision_id),
        contentChecksum: row.content_checksum ? String(row.content_checksum) : "",
        artifactBucket: row.artifact_bucket ? String(row.artifact_bucket) : null,
        artifactStorageKey: row.artifact_storage_key ? String(row.artifact_storage_key) : null,
        artifactMediaType: row.artifact_media_type ? String(row.artifact_media_type) : null,
        artifactChecksum: row.artifact_checksum ? String(row.artifact_checksum) : null,
      }));
    },

    async insertJob(input: CutoverJob): Promise<"created" | "exists"> {
      // Upsert on the deterministic job id (the historical run id) so a second
      // prepare on a populated store is a no-op instead of hitting the primary
      // key with SQLSTATE 23505. `onConflict` is only honored by `.upsert()`;
      // `.insert()` silently drops it. `ignoreDuplicates` maps to
      // `resolution=ignore-duplicates` (ON CONFLICT DO NOTHING): a repeated id
      // preserves the first prepare's row — including retained request_options
      // that were derived from a config_snapshot cleared on that first run —
      // and the null `.select()` row reports "exists" for the store contract.
      const { data, error } = await db.from("web_scrape_jobs")
        .upsert({
          id: input.id,
          institution_id: input.institutionId,
          created_by: input.createdBy,
          operation: input.operation,
          source_url: input.sourceUrl,
          state: input.state,
          request_options: input.requestOptions,
          options_purged_at: input.optionsPurgedAt,
          attempt_count: input.attemptCount,
        } as never, { onConflict: "id", ignoreDuplicates: true })
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return data ? "created" : "exists";
    },

    async linkRunAsAttempt(input: { runId: string; institutionId: string; jobId: string }): Promise<void> {
      const { error } = await db.from("web_scrape_runs")
        .update({ job_id: input.jobId, attempt: 1 } as never)
        .eq("id", input.runId)
        .eq("institution_id", input.institutionId);
      if (error) throw error;
    },

    async clearRunConfigSnapshot(input: { runId: string; institutionId: string }): Promise<void> {
      const { error } = await db.from("web_scrape_runs")
        .update({ config_snapshot: null } as never)
        .eq("id", input.runId)
        .eq("institution_id", input.institutionId);
      if (error) throw error;
    },

    async backfillResult(input: {
      revisionId: string;
      institutionId: string;
      jobId: string;
      attemptId: string;
      resultKind: "content" | "discovery";
      resultState: string;
      knowledgeSourceId: string | null;
    }): Promise<void> {
      const { error } = await db.from("web_scrape_item_revisions")
        .update({
          job_id: input.jobId,
          attempt_id: input.attemptId,
          result_kind: input.resultKind,
          result_state: input.resultState,
          knowledge_source_id: input.knowledgeSourceId,
        } as never)
        .eq("id", input.revisionId)
        .eq("institution_id", input.institutionId);
      if (error) throw error;
    },

    async rekeyItem(input: { keepItemId: string; institutionId: string; canonicalUrl: string; movedRevisionIds: string[] }): Promise<void> {
      if (input.movedRevisionIds.length > 0) {
        const { error } = await db.from("web_scrape_item_revisions")
          .update({ item_id: input.keepItemId } as never)
          .eq("institution_id", input.institutionId)
          .in("id", input.movedRevisionIds);
        if (error) throw error;
      }
      // Remove the now-empty duplicate page rows; Knowledge Items are untouched.
      const movedItems = await (async () => {
        const { data, error: itemsError } = await db.from("web_scrape_items")
          .select("id")
          .eq("institution_id", input.institutionId)
          .eq("canonical_url", input.canonicalUrl)
          .not("id", "eq", input.keepItemId);
        if (itemsError) throw itemsError;
        return asRows(data).map((row) => String(row.id));
      })();
      if (movedItems.length > 0) {
        const { error } = await db.from("web_scrape_items").delete().in("id", movedItems);
        if (error) throw error;
      }
    },

    async recordSourceConflict(input: { institutionId: string; canonicalUrl: string; itemIds: string[]; actorId: string; result: "success" | "failure" | "unknown" }): Promise<void> {
      // A stable audit event keeps conflicts visible for operator review. The
      // result must be one of the audit_events vocabulary ('success' | 'failure'
      // | 'unknown') and the actor must reference a real profile row.
      const { error } = await db.from("audit_events").insert({
        institution_id: input.institutionId,
        actor_id: input.actorId,
        action: "web_scrape_cutover.source_conflict",
        object_type: "web_scrape_item",
        object_id: input.canonicalUrl,
        result: input.result,
        metadata: { canonical_url: input.canonicalUrl, item_ids: input.itemIds },
      } as never);
      if (error) throw error;
    },

    async countRecordedSourceConflicts(): Promise<number> {
      // The audit trail persists across re-prepares even after rekeyItem
      // removes the duplicate page rows, so this count is stable.
      const { count, error } = await db.from("audit_events")
        .select("id", { count: "exact", head: true })
        .eq("action", "web_scrape_cutover.source_conflict");
      if (error) throw error;
      return count ?? 0;
    },

    async setIndexedRevision(input: { sourceId: string; institutionId: string; revisionId: string }): Promise<void> {
      const { error } = await db.from("knowledge_sources")
        .update({ indexed_revision_id: input.revisionId } as never)
        .eq("id", input.sourceId)
        .eq("institution_id", input.institutionId);
      if (error) throw error;
    },

    async snapshotIndexedBytes(input: {
      institutionId: string;
      sourceId: string;
      revisionId: string;
      artifactBucket: string;
      artifactStorageKey: string;
      artifactMediaType: string;
      artifactChecksum: string;
    }): Promise<void> {
      const { data: existing, error: existingError } = await db.from("knowledge_indexed_documents")
        .select("id")
        .eq("revision_id", input.revisionId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        const { error } = await db.from("knowledge_indexed_documents")
          .update({
            artifact_bucket: input.artifactBucket,
            artifact_storage_key: input.artifactStorageKey,
            artifact_media_type: input.artifactMediaType,
            artifact_checksum: input.artifactChecksum,
          } as never)
          .eq("id", existing.id);
        if (error) throw error;
        return;
      }
      const { error } = await db.from("knowledge_indexed_documents").insert({
        institution_id: input.institutionId,
        source_id: input.sourceId,
        revision_id: input.revisionId,
        workspace_key: "0".repeat(64),
        document_key: checksumOf(new TextEncoder().encode(input.revisionId)),
        content_checksum: input.artifactChecksum,
        pipeline_hash: "0".repeat(64),
        artifact_bucket: input.artifactBucket,
        artifact_storage_key: input.artifactStorageKey,
        artifact_media_type: input.artifactMediaType,
        artifact_checksum: input.artifactChecksum,
      } as never);
      if (error) throw error;
    },

    async scrubJobIdempotencyChecksum(input: { institutionId: string; jobId: string }): Promise<void> {
      const { error } = await db.from("web_scrape_idempotency_keys")
        .update({ request_checksum: null, checksum_purged_at: new Date().toISOString() } as never)
        .eq("institution_id", input.institutionId)
        .eq("operation", "create")
        .eq("resource_id", input.jobId)
        .is("checksum_purged_at", null);
      if (error) throw error;
    },

    async sanitizeRunAudit(input: { runId: string; institutionId: string }): Promise<void> {
      // Historical web-scrape audit rows are reduced to identifiers only; the
      // helper is idempotent and leaves non-web-scrape audit rows untouched.
      const { error } = await db.from("audit_events")
        .update({ metadata: { identifiers_only: true, run_id: input.runId } } as never)
        .eq("institution_id", input.institutionId)
        .eq("object_type", "web_scrape_run")
        .eq("object_id", input.runId);
      if (error) throw error;
    },

    async readStorageObject(input: { bucket: string; key: string }): Promise<{ bytes: Uint8Array; checksum: string } | null> {
      const { data, error } = await db.storage.from(input.bucket).download(input.key);
      if (error || !data) return null;
      const bytes = new Uint8Array(await data.arrayBuffer());
      return { bytes, checksum: checksumOf(bytes) };
    },

    async writeStorageObject(input: { bucket: string; key: string; bytes: Uint8Array; mediaType: string }): Promise<string> {
      const checksum = checksumOf(input.bytes);
      const { error } = await db.storage.from(input.bucket).upload(
        input.key,
        input.bytes,
        { contentType: input.mediaType, upsert: true },
      );
      if (error) throw error;
      return checksum;
    },

    async fetchPublicUrl(input: { url: string }): Promise<{ bytes: Uint8Array; checksum: string; mediaType: string } | null> {
      const { validatePublicJobUrl } = await import("@/lib/web-scraping/job-policy");
      const { fetchPublicDocumentBytes } = await import("@/lib/web-scraping/assets");
      await validatePublicJobUrl(input.url, { allowedHosts: [] });
      const bytes = await fetchPublicDocumentBytes({ url: input.url }, {});
      return { bytes, checksum: checksumOf(bytes), mediaType: "text/markdown" };
    },

    async listStorageObjects(bucket: string): Promise<CutoverStorageObject[]> {
      let from = 0;
      const objects: CutoverStorageObject[] = [];
      for (;;) {
        const { data, error } = await db.storage.from(bucket).list("", { limit: 1000, offset: from });
        if (error) throw error;
        if (!data || data.length === 0) break;
        for (const entry of data) {
          if (entry.id && !entry.id.endsWith("/") && typeof entry.name === "string") {
            const blob = await this.readStorageObject({ bucket, key: entry.name });
            if (blob) objects.push({ key: entry.name, bytes: blob.bytes });
          }
        }
        from += data.length;
        if (data.length < 1000) break;
      }
      return objects;
    },

    async finalizeProbe(): Promise<{ legacyModelPresent: boolean; schedulerPresent: boolean }> {
      const legacyModelPresent = await tableExists(db, "web_scrape_configs");
      const schedulerPresent = legacyModelPresent
        ? await rpcExists(db, "claim_due_web_scrape_configs")
        : false;
      return { legacyModelPresent, schedulerPresent };
    },

    async countUnlinkedRuns(): Promise<number> {
      const { count, error } = await db.from("web_scrape_runs")
        .select("id", { count: "exact", head: true })
        .is("job_id", null);
      if (error) throw error;
      return count ?? 0;
    },

    async countConfigSnapshotsRemaining(): Promise<number> {
      try {
        const { count, error } = await db.from("web_scrape_runs")
          .select("id", { count: "exact", head: true })
          .not("config_snapshot", "is", null) as unknown as { count: number | null; error: unknown };
        if (error) return 0;
        return count ?? 0;
      } catch {
        return 0;
      }
    },
  };
}

async function main() {
  const { command, output } = parseArgs();
  const store = cutoverStore(supabase);
  setWebScrapeCutoverStore(store);
  try {
    const report = await runWebScrapeCutover(command);
    writeEvidence(output, report);
    console.log(`CUTOVER_${command.toUpperCase()}_OK  readyForCleanup=${report.readyForCleanup} blockers=${report.blockers.length}`);
  } catch (error) {
    if (error instanceof WebScrapeCutoverError) {
      console.error(`CUTOVER_${command.toUpperCase()}_BLOCKED  code=${error.code}`);
      for (const blocker of error.blockers) {
        console.error(`  blocker=${blocker.code} count=${blocker.count}`);
      }
      process.exit(75);
    }
    throw error;
  }
}

main().catch((error: unknown) => {
  if (error && typeof error === "object" && !(error instanceof Error)) {
    die(JSON.stringify(error, Object.getOwnPropertyNames(error)));
  }
  die(error instanceof Error ? error.message : String(error));
});
