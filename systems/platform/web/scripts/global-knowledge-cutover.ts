import { randomUUID } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createSystemKnowledgeContext, GLOBAL_KNOWLEDGE_SPACE_ID } from "@/lib/knowledge/context";
import { cleanupSourceStorageObjects, createTextSource, deleteSource, requestKnowledgePublication } from "@/lib/knowledge/service";
import { retrieveInformation } from "@/lib/lightrag/information";
import {
  assertConfirmedRemoteDeletion,
  runGlobalKnowledgeCutover,
  type CutoverState,
  type GlobalCutoverPorts,
} from "@/lib/knowledge/cutover";

// The cutover intentionally addresses tables removed from the generated
// application surface; keep this service-role adapter isolated here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = createAdminSupabase() as any;
const env = serverEnv();
const resources = [
  "web_scrape_item_revisions", "web_scrape_run_items", "web_scrape_items",
  "web_scrape_runs", "web_scrape_result_artifacts", "web_scrape_map_selections",
  "web_scrape_idempotency_keys", "web_scrape_workers", "web_scrape_jobs",
  "knowledge_chunks", "knowledge_indexed_documents", "knowledge_parse_drafts",
  "knowledge_publication_jobs", "knowledge_jobs", "knowledge_upload_batches", "knowledge_source_revisions",
  "lightrag_reindex_campaign_items", "lightrag_reindex_campaigns",
  "lightrag_document_mappings", "knowledge_sources",
] as const;
const buckets = ["knowledge-files", "web-scrape-files"] as const;

function isMissingTableError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && (error as { code?: unknown }).code === "PGRST205";
}

function resourceIdentityColumn(table: string): string {
  return table === "web_scrape_workers" ? "worker_id" : "id";
}

function adapter() {
  return new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 30_000,
  });
}

function workspaceKey(): string {
  return deriveWorkspaceKey({
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    agentId: GLOBAL_AGENT_ID,
  });
}

async function deleteRemoteDocument(client: LightRagClient, workspace: string, document: string): Promise<void> {
  try {
    await client.deleteDocument(workspace, document, randomUUID());
  } catch (error) {
    if ((error as { code?: string }).code !== "NOT_FOUND") throw error;
    return;
  }
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const status = await client.getDocument(workspace, document);
      if (status.status === "deleted") return;
    } catch (error) {
      if ((error as { code?: string }).code === "NOT_FOUND") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
}

async function purgeSyntheticSource(sourceId: string): Promise<void> {
  const [indexed, mappings] = await Promise.all([
    db.from("knowledge_indexed_documents").select("workspace_key,document_key").eq("source_id", sourceId).eq("knowledge_space_id", "global"),
    db.from("lightrag_document_mappings").select("workspace_key,document_key").eq("source_id", sourceId).eq("knowledge_space_id", "global"),
  ]);
  if (indexed.error) throw indexed.error;
  if (mappings.error) throw mappings.error;
  const documents = new Map<string, { workspace_key: string; document_key: string }>();
  for (const row of [...(indexed.data ?? []), ...(mappings.data ?? [])]) {
    documents.set(`${row.workspace_key}:${row.document_key}`, row);
  }
  const client = adapter();
  for (const document of documents.values()) {
    await deleteRemoteDocument(client, document.workspace_key, document.document_key);
  }
  await cleanupSourceStorageObjects({
    prefix: `${GLOBAL_KNOWLEDGE_SPACE_ID}/${sourceId}`,
    storage: db.storage.from("knowledge-files") as never,
  });
  const { error } = await db.from("knowledge_sources").delete()
    .eq("id", sourceId)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID);
  if (error) throw error;
}

async function listBucket(bucket: string, prefix = ""): Promise<string[]> {
  const { data, error } = await db.storage.from(bucket).list(prefix, { limit: 1000 });
  if (error) throw error;
  const keys: string[] = [];
  for (const item of data ?? []) {
    const key = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.id === null) keys.push(...await listBucket(bucket, key));
    else keys.push(key);
  }
  return keys;
}

async function assertNoRows(table: string): Promise<void> {
  const column = resourceIdentityColumn(table);
  const { count, error } = await db.from(table).select(column, { count: "exact", head: true });
  if (isMissingTableError(error)) return;
  if (error) throw error;
  if ((count ?? 0) !== 0) throw new Error(`CUTOVER_TABLE_NOT_EMPTY:${table}`);
}

function ports(): GlobalCutoverPorts {
  async function waitForSource(sourceId: string, predicate: (row: Record<string, unknown>) => boolean): Promise<void> {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const { data, error } = await db.from("knowledge_sources")
        .select("id,status,serving_state,active_revision_id,indexed_revision_id")
        .eq("id", sourceId).eq("knowledge_space_id", "global").maybeSingle();
      if (error) throw error;
      if (data && predicate(data as Record<string, unknown>)) return;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    throw new Error("SYNTHETIC_SMOKE_TIMEOUT");
  }

  return {
    async readState(): Promise<CutoverState> {
      const { data, error } = await db.from("knowledge_cutover_state").select("mode, checkpoint").eq("id", "global").single();
      if (error) throw error;
      return { mode: data.mode, checkpoint: data.checkpoint };
    },
    async setState(mode, checkpoint) {
      const { error } = await db.rpc("set_knowledge_cutover_state", { p_mode: mode, p_checkpoint: checkpoint });
      if (error) {
        const fallback = await db.schema("private").rpc("set_knowledge_cutover_state", { p_mode: mode, p_checkpoint: checkpoint });
        if (fallback.error) throw fallback.error;
      }
    },
    async preflight() {
      for (const table of ["knowledge_jobs", "web_scrape_runs"]) {
        const { count, error } = await db.from(table).select("id", { count: "exact", head: true }).not("lease_owner", "is", null);
        if (error) throw error;
        if ((count ?? 0) !== 0) throw new Error(`CUTOVER_ACTIVE_LEASES:${table}`);
      }
      await adapter().getReadiness(workspaceKey());
      for (const bucket of buckets) await listBucket(bucket);
    },
    async purgeRemote() {
      const { data, error } = await db.from("lightrag_document_mappings").select("workspace_key, document_key");
      if (error) throw error;
      const client = adapter();
      for (const row of data ?? []) {
        try {
          await client.deleteDocument(row.workspace_key, row.document_key, randomUUID());
        } catch (error) {
          const code = String((error as { code?: string }).code ?? "");
          if (code !== "NOT_FOUND") throw error;
        }
        try {
          await client.getDocument(row.workspace_key, row.document_key);
        } catch (error) {
          const code = String((error as { code?: string }).code ?? "");
          if (code === "NOT_FOUND") {
            assertConfirmedRemoteDeletion("not_found");
            continue;
          }
          throw error;
        }
        throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
      }
    },
    async purgeStorage() {
      for (const bucket of buckets) {
        for (const key of await listBucket(bucket)) {
          const { error } = await db.storage.from(bucket).remove([key]);
          if (error) throw error;
        }
        if ((await listBucket(bucket)).length !== 0) throw new Error(`CUTOVER_STORAGE_NOT_EMPTY:${bucket}`);
      }
    },
    async purgeDatabase() {
      for (const table of resources) {
        const column = resourceIdentityColumn(table);
        const request = table === "web_scrape_workers"
          ? db.from(table).delete().not(column, "is", null)
          : db.from(table).delete().neq(column, "00000000-0000-0000-0000-000000000000");
        const { error } = await request;
        if (isMissingTableError(error)) continue;
        if (error) throw error;
      }
      const { error } = await db.from("audit_events").delete()
        .in("object_type", ["knowledge_source", "knowledge_revision", "knowledge_job", "web_scrape_job", "web_scrape_result"]);
      if (error) throw error;
    },
    async verifySchema() {
      const { data, error } = await db.from("knowledge_spaces").select("id").eq("id", "global").single();
      if (error || data?.id !== "global") throw new Error("GLOBAL_SPACE_NOT_SEEDED");
    },
    async verifyClean() {
      for (const table of resources) await assertNoRows(table);
      const { count, error } = await db.from("audit_events").select("id", { count: "exact", head: true })
        .in("object_type", ["knowledge_source", "knowledge_revision", "knowledge_job", "web_scrape_job", "web_scrape_result"]);
      if (error) throw error;
      if ((count ?? 0) !== 0) throw new Error("CUTOVER_AUDIT_NOT_EMPTY");
      for (const bucket of buckets) if ((await listBucket(bucket)).length) throw new Error(`CUTOVER_STORAGE_NOT_EMPTY:${bucket}`);
    },
    async syntheticSmoke() {
      if (process.env.GLOBAL_KNOWLEDGE_SYNTHETIC_SMOKE !== "1") {
        throw new Error("SYNTHETIC_SMOKE_CONFIRMATION_REQUIRED");
      }
      const actorId = process.env.GLOBAL_KNOWLEDGE_SMOKE_ACTOR_ID;
      const institutionId = process.env.GLOBAL_KNOWLEDGE_SMOKE_INSTITUTION_ID;
      const institutionSlug = process.env.GLOBAL_KNOWLEDGE_SMOKE_INSTITUTION_SLUG;
      if (!actorId || !institutionId || !institutionSlug) throw new Error("SYNTHETIC_SMOKE_CONFIG_REQUIRED");
      const context = createSystemKnowledgeContext({ actorId, institutionId, institutionSlug });
      const title = `Global cutover smoke ${new Date().toISOString()}`;
      const smoke = await createTextSource({ context, title, text: "Global Knowledge cutover smoke document. The singleton Agent must cite this sentence." });
      try {
        await waitForSource(smoke.sourceId, (row) => row.status === "ready" && Boolean(row.indexed_revision_id));
        await requestKnowledgePublication({
          context,
          sourceId: smoke.sourceId,
          action: "publish",
          idempotencyKey: randomUUID(),
        });
        await waitForSource(smoke.sourceId, (row) => row.serving_state === "serving");
        const result = await retrieveInformation({
          query: "What does the global cutover smoke document say?",
          signal: AbortSignal.timeout(120_000),
          onCitation: () => undefined,
          onToken: () => undefined,
        });
        if (!result.some((citation) => citation.sourceId === smoke.sourceId)) throw new Error("SYNTHETIC_SMOKE_CITATION_MISSING");
      } finally {
        try {
          await deleteSource({ context, sourceId: smoke.sourceId });
        } finally {
          await purgeSyntheticSource(smoke.sourceId);
        }
      }
    },
  };
}

runGlobalKnowledgeCutover(ports())
  .then((result) => console.log(JSON.stringify(result)))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Global cutover failed");
    process.exitCode = 1;
  });
