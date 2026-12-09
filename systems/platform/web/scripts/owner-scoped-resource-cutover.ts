import { createHash, createHmac, randomUUID } from "node:crypto";
import { LightRagClient } from "@/lib/lightrag/client";
import { LightRagParseClient } from "@/lib/knowledge/parse-client";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import {
  assertConfirmedRemoteDeletion,
  buildOwnerScopedIndexedDocumentRow,
  OWNER_SCOPED_CUTOVER_PHASES,
  runCutover,
  type CutoverState,
  type OwnerScopedCutoverPhase,
  type OwnerScopedCutoverPorts,
} from "@/lib/knowledge/cutover";

const GLOBAL_LEGACY_SPACE = "global";
const STORAGE_BUCKETS = ["knowledge-files", "web-scrape-files"] as const;
const AUDIT_OBJECT_TYPES = [
  "knowledge_source",
  "knowledge_revision",
  "knowledge_job",
  "web_scrape_job",
  "web_scrape_result",
] as const;

// Current resource tables only. Skill and MCP tables are intentionally absent:
// their owner-scoped rows are not part of this destructive Knowledge cutover.
const RESOURCE_TABLES = [
  "web_scrape_result_artifacts",
  "web_scrape_map_selections",
  "web_scrape_item_revisions",
  "web_scrape_items",
  "web_scrape_runs",
  "web_scrape_workers",
  "web_scrape_idempotency_keys",
  "web_scrape_jobs",
  "knowledge_chunks",
  "knowledge_indexed_documents",
  "knowledge_parse_drafts",
  "knowledge_publication_jobs",
  "knowledge_jobs",
  "knowledge_upload_batches",
  "lightrag_document_mappings",
  "lightrag_reindex_campaign_items",
  "lightrag_reindex_campaigns",
  "knowledge_source_revisions",
  "knowledge_sources",
] as const;

const DATABASE_PURGE_ORDER = [
  "web_scrape_result_artifacts",
  "web_scrape_map_selections",
  "web_scrape_item_revisions",
  "web_scrape_items",
  "web_scrape_runs",
  "web_scrape_workers",
  "web_scrape_idempotency_keys",
  "web_scrape_jobs",
  "knowledge_chunks",
  "knowledge_indexed_documents",
  "knowledge_parse_drafts",
  "knowledge_publication_jobs",
  "lightrag_document_mappings",
  "lightrag_reindex_campaign_items",
  "lightrag_reindex_campaigns",
  "knowledge_jobs",
  "knowledge_source_revisions",
  "knowledge_upload_batches",
  "knowledge_sources",
] as const;

type LooseDb = ReturnType<typeof createAdminSupabase>;
type LooseQuery = {
  select(columns: string, options?: { count?: "exact"; head?: boolean }): LooseQuery;
  insert(values: Record<string, unknown>): LooseQuery;
  delete(): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  in(column: string, values: unknown[]): LooseQuery;
  is(column: string, value: unknown): LooseQuery;
  not(column: string, operator: string, value: unknown): LooseQuery;
  or(filters: string): LooseQuery;
  update(values: Record<string, unknown>): LooseQuery;
  limit(count: number): LooseQuery;
  single(): Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  then<
    TResult1 = { count?: number; error: { message: string; code?: string } | null },
    TResult2 = never,
  >(
    onfulfilled?:
      | ((value: {
          count?: number;
          error: { message: string; code?: string } | null;
        }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};
type ResourceContext = {
  actorId: string;
  portal: "platform" | "workspace";
  institutionId: string | null;
  institutionSlug: string | null;
};
type SmokeSource = {
  sourceId: string;
  revisionId: string;
  mappingId: string;
  documentKey: string;
  spaceId: string;
  storagePath: string;
};
type SmokeResources = {
  sourceIds: string[];
  mappingIds: string[];
  documentKeys: Array<{ workspaceKey: string; documentKey: string }>;
  mcpConnections: Array<{ id: string; context: ResourceContext }>;
  skills: Array<{ id: string; context: ResourceContext }>;
  scrapeJobIds: string[];
  scrapeItemIds: string[];
  scrapeRevisionIds: string[];
  storagePaths: Array<{ bucket: string; path: string }>;
};

function looseDb(db: LooseDb): LooseDb & {
  from(table: string): LooseQuery;
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
} {
  // The release adapter deliberately addresses service-only tables and RPCs
  // that are not browser application interfaces.
  return db as unknown as LooseDb & {
    from(table: string): LooseQuery;
    rpc(
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  };
}

function isMissingTableError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "PGRST205"
  );
}

function errorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? String(code) : "";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "unknown";
}

type LooseDbError = { message: string; code?: string };

function throwLooseDbError(error: LooseDbError): never {
  const wrapped = new Error(error.message);
  Object.assign(wrapped, error);
  throw wrapped;
}

function isNotFound(error: unknown): boolean {
  return (
    errorCode(error) === "NOT_FOUND" ||
    errorCode(error) === "PGRST116" ||
    (error as { status?: unknown }).status === 404
  );
}

function identityColumn(table: string): string {
  return table === "web_scrape_workers" ? "worker_id" : "id";
}

async function rpc(db: LooseDb, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await looseDb(db).rpc(name, args);
  if (error) throwLooseDbError(error);
  return data;
}

async function countRows(
  db: LooseDb,
  table: string,
  configure?: (query: LooseQuery) => LooseQuery,
): Promise<number> {
  let query = looseDb(db).from(table).select(identityColumn(table), { count: "exact", head: true });
  if (configure) query = configure(query);
  const { count, error } = await query;
  if (isMissingTableError(error)) return 0;
  if (error) throwLooseDbError(error);
  return count ?? 0;
}

async function assertNoRows(
  db: LooseDb,
  table: string,
  configure?: (query: LooseQuery) => LooseQuery,
): Promise<void> {
  const count = await countRows(db, table, configure);
  if (count !== 0) throw new Error(`CUTOVER_TABLE_NOT_EMPTY:${table}`);
}

async function listPrefix(db: LooseDb, bucket: string, prefix: string): Promise<string[]> {
  const storage = looseDb(db).storage.from(bucket);
  const paths: string[] = [];
  const visit = async (path: string): Promise<void> => {
    let offset = 0;
    for (;;) {
      const { data, error } = await storage.list(path, { limit: 1000, offset });
      if (error) throw error;
      const entries = data;
      for (const entry of entries) {
        const child = path ? `${path}/${entry.name}` : entry.name;
        if (entry.id === null) await visit(child);
        else paths.push(child);
      }
      if (entries.length < 1000) return;
      offset += entries.length;
    }
  };
  await visit(prefix);
  return paths;
}

async function assertPrefixEmpty(db: LooseDb, bucket: string, prefix: string): Promise<void> {
  const paths = await listPrefix(db, bucket, prefix);
  if (paths.length !== 0) throw new Error(`CUTOVER_STORAGE_NOT_EMPTY:${bucket}:${prefix}`);
}

function environment(): ReturnType<typeof serverEnv> {
  return serverEnv();
}

function lightRagClient(env: ReturnType<typeof serverEnv>): LightRagClient {
  return new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 30_000,
  });
}

function parseClient(env: ReturnType<typeof serverEnv>): LightRagParseClient {
  return new LightRagParseClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 30_000,
  });
}

async function waitForRemoteDocument(
  client: LightRagClient,
  workspaceKey: string,
  documentKey: string,
): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      const status = await client.getDocument(workspaceKey, documentKey);
      if (status.status === "deleted") {
        assertConfirmedRemoteDeletion("deleted");
        return;
      }
      if (Date.now() >= deadline) throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
    } catch (error) {
      if (isNotFound(error)) {
        assertConfirmedRemoteDeletion("not_found");
        return;
      }
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function deleteRemoteDocument(
  client: LightRagClient,
  workspaceKey: string,
  documentKey: string,
): Promise<void> {
  try {
    const response = await client.deleteDocument(workspaceKey, documentKey, randomUUID());
    if (response.status === "deleted") {
      assertConfirmedRemoteDeletion("deleted");
      return;
    }
  } catch (error) {
    if (!isNotFound(error)) throw error;
    assertConfirmedRemoteDeletion("not_found");
    return;
  }
  await waitForRemoteDocument(client, workspaceKey, documentKey);
}

async function deleteRemoteParseJob(
  client: LightRagParseClient,
  workspaceKey: string,
  parseJobKey: string,
): Promise<void> {
  try {
    const response = await client.deleteParseJob(workspaceKey, parseJobKey, randomUUID());
    if (response.status === "deleted") {
      assertConfirmedRemoteDeletion("deleted");
      return;
    }
  } catch (error) {
    if (!isNotFound(error)) throw error;
    assertConfirmedRemoteDeletion("not_found");
    return;
  }
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      const status = await client.getParseJob(workspaceKey, parseJobKey);
      if (status.status === "deleted") {
        assertConfirmedRemoteDeletion("deleted");
        return;
      }
    } catch (error) {
      if (isNotFound(error)) {
        assertConfirmedRemoteDeletion("not_found");
        return;
      }
      throw error;
    }
    if (Date.now() >= deadline) throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function purgeAuditRows(db: LooseDb, objectIds?: string[]): Promise<void> {
  if (objectIds && objectIds.length === 0) return;
  try {
    await rpc(db, "purge_owner_scoped_resource_audit_events", {
      p_object_types: [...AUDIT_OBJECT_TYPES],
      p_object_ids: objectIds ? [...new Set(objectIds)] : null,
    });
  } catch (error) {
    throw new Error(`AUDIT_PURGE_FAILED:${errorMessage(error)}`, { cause: error });
  }
}

async function clearDestructivePointers(db: LooseDb): Promise<void> {
  const updates: Array<[string, string]> = [
    ["knowledge_sources", "active_revision_id"],
    ["knowledge_sources", "latest_revision_id"],
    ["knowledge_sources", "indexed_revision_id"],
    ["web_scrape_items", "active_scrape_revision_id"],
    ["web_scrape_item_revisions", "promoted_revision_id"],
    ["web_scrape_runs", "parent_run_id"],
  ];
  for (const [table, column] of updates) {
    const { error } = await looseDb(db)
      .from(table)
      .update({ [column]: null })
      .eq("knowledge_space_id", GLOBAL_LEGACY_SPACE);
    if (isMissingTableError(error)) continue;
    if (error) throwLooseDbError(error);
  }
}

async function deleteGlobalRows(db: LooseDb): Promise<void> {
  await clearDestructivePointers(db);
  for (const table of DATABASE_PURGE_ORDER) {
    const column = identityColumn(table);
    const request = looseDb(db).from(table).delete().eq("knowledge_space_id", GLOBAL_LEGACY_SPACE);
    const { error } = await request;
    if (isMissingTableError(error)) continue;
    if (error) throw new Error(`DATABASE_PURGE_FAILED:${table}:${error.message}`);
    // Keep the filter explicit for worker rows, whose identity column is not id.
    void column;
  }
}

function ownerDocumentKey(
  secret: string,
  spaceId: string,
  sourceId: string,
  revisionId: string,
  jobId: string,
): string {
  return createHmac("sha256", Buffer.from(secret, "base64"))
    .update(`owner-document:v1:${spaceId}:${sourceId}:${revisionId}:${jobId}`)
    .digest("hex");
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function contextArgs(context: ResourceContext) {
  return {
    p_actor_id: context.actorId,
    p_portal: context.portal,
    p_context_institution_id: context.institutionId,
    p_context_institution_slug: context.institutionSlug,
  };
}

async function smokeSpaceId(db: LooseDb, context: ResourceContext): Promise<string> {
  const query = looseDb(db)
    .from("knowledge_spaces")
    .select("id,owner_scope,institution_id")
    .eq("owner_scope", context.portal === "platform" ? "platform" : "institution");
  const scoped =
    context.institutionId === null
      ? query.is("institution_id", null)
      : query.eq("institution_id", context.institutionId);
  const { data, error } = await scoped.single();
  if (error || !data.id) throw error ?? new Error("SMOKE_SPACE_NOT_FOUND");
  return data.id;
}

async function processOwnerSource(
  db: LooseDb,
  env: ReturnType<typeof serverEnv>,
  client: LightRagClient,
  input: {
    context: ResourceContext;
    spaceId: string;
    sourceId: string;
    revisionId: string;
    jobId: string;
    content: Uint8Array;
    storagePath: string;
    sourceTitle: string;
    resources?: SmokeResources;
  },
): Promise<SmokeSource> {
  const contentChecksum = sha256(input.content);
  const workspaceKey = deriveWorkspaceKey({
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    agentId: GLOBAL_AGENT_ID,
  });
  const documentKey = ownerDocumentKey(
    env.LIGHTRAG_WORKSPACE_SECRET,
    input.spaceId,
    input.sourceId,
    input.revisionId,
    input.jobId,
  );
  input.resources?.documentKeys.push({ workspaceKey, documentKey });
  const readiness = await client.getReadiness(workspaceKey);
  await client.uploadDocument(
    workspaceKey,
    {
      documentKey,
      filename: input.sourceTitle,
      mediaType: "text/plain",
      contentChecksum,
      pipelineHash: readiness.pipelineHash,
    },
    input.content,
    randomUUID(),
  );
  const deadline = Date.now() + 120_000;
  for (;;) {
    const status = await client.getDocument(workspaceKey, documentKey);
    if (status.status === "processed") break;
    if (status.status === "failed") throw new Error("SYNTHETIC_SMOKE_KNOWLEDGE_FAILED");
    if (Date.now() >= deadline) throw new Error("SYNTHETIC_SMOKE_TIMEOUT");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  const mappingId = randomUUID();
  const { error: mappingError } = await looseDb(db).from("lightrag_document_mappings").insert({
    id: mappingId,
    knowledge_space_id: input.spaceId,
    agent_id: GLOBAL_AGENT_ID,
    source_id: input.sourceId,
    revision_id: input.revisionId,
    workspace_key: workspaceKey,
    document_key: documentKey,
    content_checksum: contentChecksum,
    pipeline_hash: readiness.pipelineHash,
    state: "processed",
    serving_at: new Date().toISOString(),
  });
  if (mappingError) throw mappingError;
  input.resources?.mappingIds.push(mappingId);

  const { error: indexedDocumentError } = await (
    looseDb(db).from("knowledge_indexed_documents") as unknown as LooseQuery
  ).insert(
    buildOwnerScopedIndexedDocumentRow({
      id: randomUUID(),
      spaceId: input.spaceId,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
      workspaceKey,
      documentKey,
      contentChecksum,
      pipelineHash: readiness.pipelineHash,
      storagePath: input.storagePath,
    }),
  );
  if (indexedDocumentError) throwLooseDbError(indexedDocumentError);

  const now = new Date().toISOString();
  const { error: revisionError } = await looseDb(db)
    .from("knowledge_source_revisions")
    .update({ status: "ready", serving_state: "serving", activated_at: now })
    .eq("id", input.revisionId)
    .eq("knowledge_space_id", input.spaceId);
  if (revisionError) throw revisionError;
  const { error: sourceError } = await looseDb(db)
    .from("knowledge_sources")
    .update({
      status: "ready",
      is_active: true,
      serving_state: "serving",
      indexed_revision_id: input.revisionId,
      active_revision_id: input.revisionId,
      latest_revision_id: input.revisionId,
      updated_at: now,
    })
    .eq("id", input.sourceId)
    .eq("knowledge_space_id", input.spaceId);
  if (sourceError) throw sourceError;
  const { error: jobError } = await looseDb(db)
    .from("knowledge_jobs")
    .update({ status: "completed", progress: 100, completed_at: now })
    .eq("id", input.jobId)
    .eq("knowledge_space_id", input.spaceId);
  if (jobError) throw jobError;

  await rpc(db, "request_knowledge_publication", {
    ...contextArgs(input.context),
    p_source_id: input.sourceId,
    p_expected_version: 1,
    p_idempotency_key: randomUUID(),
  });
  const { error: publicationError } = await looseDb(db)
    .from("knowledge_publication_jobs")
    .update({ status: "completed", completed_at: now })
    .eq("source_id", input.sourceId)
    .eq("knowledge_space_id", input.spaceId);
  if (publicationError) throw publicationError;

  const { error: servingMappingError } = await looseDb(db)
    .from("lightrag_document_mappings")
    .update({ state: "serving", serving_at: now })
    .eq("id", mappingId)
    .eq("knowledge_space_id", input.spaceId);
  if (servingMappingError) throw servingMappingError;

  return {
    sourceId: input.sourceId,
    revisionId: input.revisionId,
    mappingId,
    documentKey,
    spaceId: input.spaceId,
    storagePath: input.storagePath,
  };
}

async function createSmokeSource(
  db: LooseDb,
  env: ReturnType<typeof serverEnv>,
  client: LightRagClient,
  context: ResourceContext,
  label: string,
  resources?: SmokeResources,
): Promise<SmokeSource> {
  const sourceId = randomUUID();
  const revisionId = randomUUID();
  const spaceId = await smokeSpaceId(db, context);
  const content = new TextEncoder().encode(`Owner-scoped cutover smoke ${label}.`);
  const prefix = context.portal === "platform" ? "platform" : (context.institutionId ?? "null");
  const storagePath = `${prefix}/${sourceId}/revisions/${revisionId}.txt`;
  const created = (await rpc(db, "create_knowledge_text_source_with_snapshot", {
    ...contextArgs(context),
    p_source_id: sourceId,
    p_revision_id: revisionId,
    p_title: `Owner-scoped smoke ${label}`,
    p_original_text: new TextDecoder().decode(content),
    p_bucket: "knowledge-files",
    p_path: storagePath,
    p_checksum: sha256(content),
  })) as Array<{ job_id: string }> | null;
  resources?.sourceIds.push(sourceId);
  const actualJobId = created?.[0]?.job_id;
  if (!actualJobId) throw new Error("SMOKE_SOURCE_JOB_NOT_CREATED");
  resources?.storagePaths.push({ bucket: "knowledge-files", path: storagePath });
  const { error: uploadError } = await looseDb(db)
    .storage.from("knowledge-files")
    .upload(storagePath, content, {
      contentType: "text/plain",
      upsert: false,
    });
  if (uploadError) throw uploadError;
  return processOwnerSource(db, env, client, {
    context,
    spaceId,
    sourceId,
    revisionId,
    jobId: actualJobId,
    content,
    storagePath,
    sourceTitle: `owner-scoped-${label}.txt`,
    resources,
  });
}

async function createSmokeMcp(db: LooseDb, context: ResourceContext): Promise<string> {
  const connectionId = (await rpc(db, "create_mcp_connection", {
    ...contextArgs(context),
    p_name: `Owner-scoped smoke ${context.portal} MCP`,
    p_endpoint: "http://127.0.0.1:9/smoke",
    p_reference_adapter: true,
    p_auth_type: "none",
    p_encrypted_credential: null,
    p_credential_iv: null,
    p_credential_tag: null,
  })) as string;
  await rpc(db, "replace_mcp_discovery", {
    p_actor_id: context.actorId,
    p_connection_id: connectionId,
    p_tools: [
      {
        name: "smoke_tool",
        description: "Smoke tool",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    p_health: { status: "healthy", smoke: true },
  });
  await rpc(db, "record_mcp_health", {
    p_actor_id: context.actorId,
    p_connection_id: connectionId,
    p_status: "healthy",
    p_health_metadata: { smoke: true },
  });
  return connectionId;
}

async function createSmokeSkill(
  db: LooseDb,
  context: ResourceContext,
  agentId: string,
): Promise<string> {
  const skillId = randomUUID();
  const prefix = context.portal === "platform" ? "platform" : (context.institutionId ?? "null");
  const result = (await rpc(db, "commit_skill_revision", {
    ...contextArgs(context),
    p_agent_id: agentId,
    p_skill_id: skillId,
    p_expected_lock_version: 0,
    p_name: `Owner-scoped smoke ${context.portal}`,
    p_description: "Release smoke skill",
    p_instructions: "Return the smoke response.",
    p_source: "manual",
    p_root_checksum: "a".repeat(64),
    p_file_manifest: [
      {
        path: "SKILL.md",
        mime_type: "text/markdown",
        byte_size: 32,
        checksum: "a".repeat(64),
        is_text: true,
        storage_key: `${prefix}/${skillId}/smoke/SKILL.md`,
      },
    ],
  })) as { lock_version: number };
  await rpc(db, "set_skill_publication", {
    p_actor_id: context.actorId,
    p_skill_id: skillId,
    p_expected_lock_version: result.lock_version,
    p_target_status: "published",
  });
  return skillId;
}

async function createSmokeScrape(
  db: LooseDb,
  context: ResourceContext,
  env: ReturnType<typeof serverEnv>,
  client: LightRagClient,
  resources?: SmokeResources,
): Promise<{ jobId: string; revisionId: string; source: SmokeSource }> {
  const key = randomUUID();
  const payload = {
    operation: "scrape",
    sourceUrl: "https://example.invalid/owner-scoped-smoke",
    options: { smoke: true },
  };
  const jobId = (await rpc(db, "create_web_scrape_job", {
    ...contextArgs(context),
    p_payload: payload,
    p_key: key,
    p_checksum: sha256(new TextEncoder().encode(JSON.stringify(payload))),
  })) as string;
  resources?.scrapeJobIds.push(jobId);
  const spaceId = await smokeSpaceId(db, context);
  const { data: run, error: runError } = await looseDb(db)
    .from("web_scrape_runs")
    .select("id")
    .eq("job_id", jobId)
    .eq("knowledge_space_id", spaceId)
    .single();
  if (runError) throw runError;
  const itemId = randomUUID();
  const revisionId = randomUUID();
  const artifactPath = `${context.institutionId ?? "null"}/${jobId}/smoke/${revisionId}.md`;
  const content = new TextEncoder().encode("Owner-scoped scrape promotion smoke.");
  resources?.storagePaths.push({ bucket: "web-scrape-files", path: artifactPath });
  const { error: itemError } = await looseDb(db).from("web_scrape_items").insert({
    id: itemId,
    knowledge_space_id: spaceId,
    canonical_url: payload.sourceUrl,
  });
  if (itemError) throw itemError;
  resources?.scrapeItemIds.push(itemId);
  resources?.scrapeRevisionIds.push(revisionId);
  const { error: revisionError } = await looseDb(db)
    .from("web_scrape_item_revisions")
    .insert({
      id: revisionId,
      knowledge_space_id: spaceId,
      item_id: itemId,
      job_id: jobId,
      run_id: run.id,
      attempt_id: run.id,
      canonical_url: payload.sourceUrl,
      final_url: payload.sourceUrl,
      title: "Owner-scoped scrape smoke",
      result_kind: "content",
      state: "needs_review",
      media_type: "text/markdown",
      byte_size: content.byteLength,
      raw_checksum: sha256(content),
      normalized_storage_key: artifactPath,
      normalized_checksum: sha256(content),
      original_storage_key: artifactPath,
      candidate_workspace_key: "b".repeat(64),
      candidate_document_key: "c".repeat(64),
    });
  if (revisionError) throw revisionError;
  const { error: artifactError } = await looseDb(db)
    .from("web_scrape_result_artifacts")
    .insert({
      id: randomUUID(),
      knowledge_space_id: spaceId,
      result_id: revisionId,
      storage_key: artifactPath,
      format: "markdown",
      media_type: "text/markdown",
      byte_size: content.byteLength,
      checksum: sha256(content),
    });
  if (artifactError) throw artifactError;
  const { error: uploadError } = await looseDb(db)
    .storage.from("web-scrape-files")
    .upload(artifactPath, content, {
      contentType: "text/markdown",
      upsert: false,
    });
  if (uploadError) throw uploadError;
  const source = await createSmokeSource(db, env, client, context, "scrape", resources);
  const { error: promoteError } = await looseDb(db)
    .from("web_scrape_item_revisions")
    .update({
      state: "indexed",
      knowledge_source_id: source.sourceId,
      promoted_revision_id: source.revisionId,
    })
    .eq("id", revisionId)
    .eq("knowledge_space_id", spaceId);
  if (promoteError) throw promoteError;
  const { error: itemUpdateError } = await looseDb(db)
    .from("web_scrape_items")
    .update({ active_scrape_revision_id: revisionId })
    .eq("id", itemId)
    .eq("knowledge_space_id", spaceId);
  if (itemUpdateError) throw itemUpdateError;
  const { error: jobUpdateError } = await looseDb(db)
    .from("web_scrape_jobs")
    .update({
      state: "completed",
      terminal_at: new Date().toISOString(),
      request_options: null,
      options_purged_at: new Date().toISOString(),
    })
    .eq("id", jobId)
    .eq("knowledge_space_id", spaceId);
  if (jobUpdateError) throw jobUpdateError;
  const { data: promoted, error: promotedError } = await looseDb(db)
    .from("web_scrape_item_revisions")
    .select("knowledge_space_id,knowledge_source_id")
    .eq("id", revisionId)
    .single();
  if (
    promotedError ||
    promoted.knowledge_space_id !== source.spaceId ||
    promoted.knowledge_source_id !== source.sourceId
  ) {
    throw new Error("OWNER_PRESERVING_PROMOTION_FAILED");
  }
  return { jobId, revisionId, source };
}

async function retrieveSmokeDocument(
  db: LooseDb,
  client: LightRagClient,
  env: ReturnType<typeof serverEnv>,
  source: SmokeSource,
): Promise<void> {
  const workspaceKey = deriveWorkspaceKey({
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    agentId: GLOBAL_AGENT_ID,
  });
  const references: string[] = [];
  for await (const event of client.queryStream(
    workspaceKey,
    "What does the owner scoped smoke document say?",
  )) {
    if (event.type === "references")
      references.push(...event.references.map((reference) => reference.documentKey));
  }
  if (!references.includes(source.documentKey)) throw new Error("SYNTHETIC_SMOKE_CITATION_MISSING");
  const { data, error } = await looseDb(db)
    .from("lightrag_document_mappings")
    .select("source_id,knowledge_space_id,state")
    .eq("document_key", source.documentKey)
    .single();
  if (
    error ||
    data.source_id !== source.sourceId ||
    data.knowledge_space_id !== source.spaceId ||
    data.state !== "serving"
  ) {
    throw new Error("SYNTHETIC_SMOKE_SCOPE_MISMATCH");
  }
}

async function cleanupSmokeResources(
  db: LooseDb,
  env: ReturnType<typeof serverEnv>,
  client: LightRagClient,
  resources: SmokeResources,
): Promise<void> {
  const mappings = resources.documentKeys;
  for (const mapping of mappings)
    await deleteRemoteDocument(client, mapping.workspaceKey, mapping.documentKey);
  for (const resource of resources.mcpConnections) {
    try {
      await rpc(db, "delete_mcp_connection", {
        p_actor_id: resource.context.actorId,
        p_connection_id: resource.id,
      });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  for (const resource of resources.skills) {
    const id = resource.id;
    const { data, error } = await looseDb(db)
      .from("skills")
      .select("lock_version")
      .eq("id", id)
      .single();
    if (!error) {
      await rpc(db, "hard_delete_skill", {
        p_actor_id: resource.context.actorId,
        p_skill_id: id,
        p_expected_lock_version: data.lock_version,
      });
    } else if (!isNotFound(error)) {
      throw error;
    }
    const { error: cleanupError } = await looseDb(db)
      .from("skill_package_cleanup_jobs")
      .delete()
      .eq("skill_id", id);
    if (cleanupError && !isMissingTableError(cleanupError)) throw cleanupError;
  }
  for (const path of resources.storagePaths) {
    const { error } = await looseDb(db).storage.from(path.bucket).remove([path.path]);
    if (error) throw error;
  }
  for (const id of resources.scrapeRevisionIds) {
    const { data: revision, error: revisionReadError } = await looseDb(db)
      .from("web_scrape_item_revisions")
      .select("item_id,knowledge_space_id")
      .eq("id", id)
      .single();
    if (revisionReadError && !isNotFound(revisionReadError)) throw revisionReadError;
    if (revision) {
      const { error: itemPointerError } = await looseDb(db)
        .from("web_scrape_items")
        .update({ active_scrape_revision_id: null, knowledge_source_id: null })
        .eq("id", revision.item_id)
        .eq("knowledge_space_id", revision.knowledge_space_id);
      if (itemPointerError) throw itemPointerError;
    }
    const { error: selectionError } = await looseDb(db)
      .from("web_scrape_map_selections")
      .delete()
      .eq("parent_result_id", id);
    if (selectionError && !isMissingTableError(selectionError)) throw selectionError;
    const { error } = await looseDb(db)
      .from("web_scrape_result_artifacts")
      .delete()
      .eq("result_id", id);
    if (error && !isMissingTableError(error)) throw error;
    const { error: revisionError } = await looseDb(db)
      .from("web_scrape_item_revisions")
      .update({ promoted_revision_id: null, knowledge_source_id: null })
      .eq("id", id);
    if (revisionError && !isNotFound(revisionError)) throw revisionError;
    const { error: deleteRevisionError } = await looseDb(db)
      .from("web_scrape_item_revisions")
      .delete()
      .eq("id", id);
    if (deleteRevisionError && !isNotFound(deleteRevisionError)) throw deleteRevisionError;
  }
  for (const id of resources.scrapeJobIds) {
    const { error: runError } = await looseDb(db).from("web_scrape_runs").delete().eq("job_id", id);
    if (runError && !isNotFound(runError)) throw runError;
    const { error: idemError } = await looseDb(db)
      .from("web_scrape_idempotency_keys")
      .delete()
      .eq("resource_id", id);
    if (idemError && !isNotFound(idemError)) throw idemError;
    const { error: jobError } = await looseDb(db).from("web_scrape_jobs").delete().eq("id", id);
    if (jobError && !isNotFound(jobError)) throw jobError;
  }
  for (const id of resources.scrapeItemIds) {
    const { error: itemDeleteError } = await looseDb(db)
      .from("web_scrape_items")
      .delete()
      .eq("id", id);
    if (itemDeleteError && !isNotFound(itemDeleteError)) throw itemDeleteError;
  }
  for (const id of resources.mappingIds) {
    const { error } = await looseDb(db).from("lightrag_document_mappings").delete().eq("id", id);
    if (error && !isNotFound(error)) throw error;
  }
  for (const id of resources.sourceIds) {
    const { error: sourcePointerError } = await looseDb(db)
      .from("knowledge_sources")
      .update({ active_revision_id: null, latest_revision_id: null, indexed_revision_id: null })
      .eq("id", id);
    if (sourcePointerError && !isNotFound(sourcePointerError)) throw sourcePointerError;
    const { error: sourceError } = await looseDb(db)
      .from("knowledge_sources")
      .delete()
      .eq("id", id);
    if (sourceError && !isNotFound(sourceError)) throw sourceError;
  }
  await purgeAuditRows(db, [
    ...resources.sourceIds,
    ...resources.scrapeJobIds,
    ...resources.scrapeRevisionIds,
  ]);
  for (const bucket of STORAGE_BUCKETS) await assertPrefixEmpty(db, bucket, GLOBAL_LEGACY_SPACE);
  void env;
}

async function syntheticSmoke(db: LooseDb): Promise<void> {
  if (process.env.OWNER_SCOPED_SYNTHETIC_SMOKE !== "1") {
    throw new Error("SYNTHETIC_SMOKE_CONFIRMATION_REQUIRED");
  }
  const platformActorId = process.env.OWNER_SCOPED_SMOKE_PLATFORM_ACTOR_ID;
  const institutionActorId = process.env.OWNER_SCOPED_SMOKE_INSTITUTION_ACTOR_ID;
  const institutionId = process.env.OWNER_SCOPED_SMOKE_INSTITUTION_ID;
  const institutionSlug = process.env.OWNER_SCOPED_SMOKE_INSTITUTION_SLUG;
  if (!platformActorId || !institutionActorId || !institutionId || !institutionSlug) {
    throw new Error("SYNTHETIC_SMOKE_CONFIG_REQUIRED");
  }
  const env = environment();
  const client = lightRagClient(env);
  const platform: ResourceContext = {
    actorId: platformActorId,
    portal: "platform",
    institutionId: null,
    institutionSlug: null,
  };
  const institution: ResourceContext = {
    actorId: institutionActorId,
    portal: "workspace",
    institutionId,
    institutionSlug,
  };
  const resources: SmokeResources = {
    sourceIds: [],
    mappingIds: [],
    documentKeys: [],
    mcpConnections: [],
    skills: [],
    scrapeJobIds: [],
    scrapeItemIds: [],
    scrapeRevisionIds: [],
    storagePaths: [],
  };
  try {
    const platformSource = await createSmokeSource(
      db,
      env,
      client,
      platform,
      "platform",
      resources,
    );
    const institutionSource = await createSmokeSource(
      db,
      env,
      client,
      institution,
      "institution",
      resources,
    );
    await retrieveSmokeDocument(db, client, env, platformSource);
    await retrieveSmokeDocument(db, client, env, institutionSource);
    const platformMcp = await createSmokeMcp(db, platform);
    resources.mcpConnections.push({ id: platformMcp, context: platform });
    const institutionMcp = await createSmokeMcp(db, institution);
    resources.mcpConnections.push({ id: institutionMcp, context: institution });
    const platformSkill = await createSmokeSkill(db, platform, GLOBAL_AGENT_ID);
    resources.skills.push({ id: platformSkill, context: platform });
    const institutionSkill = await createSmokeSkill(db, institution, GLOBAL_AGENT_ID);
    resources.skills.push({ id: institutionSkill, context: institution });
    await createSmokeScrape(db, institution, env, client, resources);
    await cleanupSmokeResources(db, env, client, resources);
    for (const table of RESOURCE_TABLES) await assertNoRows(db, table);
    for (const bucket of STORAGE_BUCKETS) await assertPrefixEmpty(db, bucket, GLOBAL_LEGACY_SPACE);
  } catch (error) {
    // Best-effort cleanup is intentionally attempted, but the original error
    // remains the release blocker and maintenance mode is retained by runner.
    await cleanupSmokeResources(db, env, client, resources).catch(() => undefined);
    throw error;
  }
}

export function createOwnerScopedCutoverPorts(db = createAdminSupabase()): OwnerScopedCutoverPorts {
  const env = environment();
  const client = lightRagClient(env);
  const parser = parseClient(env);
  const unsafeDb = db;
  const readState = async (): Promise<CutoverState> => {
    const { data, error } = await looseDb(unsafeDb)
      .from("knowledge_cutover_state")
      .select("mode,checkpoint")
      .eq("id", "global")
      .single();
    if (error) throw error;
    return { mode: data.mode as CutoverState["mode"], checkpoint: data.checkpoint };
  };
  const setState = async (mode: "active" | "maintenance", checkpoint: string): Promise<void> => {
    await rpc(unsafeDb, "set_knowledge_cutover_state", { p_mode: mode, p_checkpoint: checkpoint });
  };
  return {
    readState,
    setState,
    async preflight() {
      if (process.env.OWNER_SCOPED_WORKERS_STOPPED !== "1") throw new Error("WORKERS_NOT_STOPPED");
      const leaseTables = ["knowledge_jobs", "knowledge_publication_jobs", "web_scrape_runs"];
      for (const table of leaseTables) {
        const count = await countRows(unsafeDb, table, (query) =>
          query
            .eq("knowledge_space_id", GLOBAL_LEGACY_SPACE)
            .or("lease_owner.not.is.null,lease_expires_at.not.is.null"),
        );
        if (count !== 0) throw new Error(`CUTOVER_ACTIVE_LEASES:${table}`);
      }
      const indexLeaseCount = await countRows(unsafeDb, "web_scrape_item_revisions", (query) =>
        query
          .eq("knowledge_space_id", GLOBAL_LEGACY_SPACE)
          .or("index_lease_owner.not.is.null,index_lease_expires_at.not.is.null"),
      );
      if (indexLeaseCount !== 0) throw new Error("CUTOVER_ACTIVE_LEASES:web_scrape_item_revisions");
      await client.getReadiness(
        deriveWorkspaceKey({ secret: env.LIGHTRAG_WORKSPACE_SECRET, agentId: GLOBAL_AGENT_ID }),
      );
      const inventory = Object.fromEntries(
        await Promise.all(
          RESOURCE_TABLES.map(
            async (table) =>
              [
                table,
                await countRows(unsafeDb, table, (query) =>
                  query.eq("knowledge_space_id", GLOBAL_LEGACY_SPACE),
                ),
              ] as const,
          ),
        ),
      );
      const storage = Object.fromEntries(
        await Promise.all(
          STORAGE_BUCKETS.map(
            async (bucket) =>
              [bucket, (await listPrefix(unsafeDb, bucket, GLOBAL_LEGACY_SPACE)).length] as const,
          ),
        ),
      );
      const { count: auditCount, error: auditError } = await looseDb(unsafeDb)
        .from("audit_events")
        .select("id", { count: "exact", head: true })
        .in("object_type", [...AUDIT_OBJECT_TYPES]);
      if (auditError) throw auditError;
      console.info(
        JSON.stringify({ phase: "preflight", inventory, storage, auditRows: auditCount ?? 0 }),
      );
    },
    async purgeRemote() {
      const { data: mappings, error: mappingError } = await looseDb(unsafeDb)
        .from("lightrag_document_mappings")
        .select("workspace_key,document_key")
        .eq("knowledge_space_id", GLOBAL_LEGACY_SPACE);
      if (mappingError) throw mappingError;
      for (const mapping of mappings)
        await deleteRemoteDocument(client, mapping.workspace_key, mapping.document_key);
      const { data: jobs, error: jobsError } = await looseDb(unsafeDb)
        .from("knowledge_jobs")
        .select("draft_id")
        .eq("knowledge_space_id", GLOBAL_LEGACY_SPACE)
        .eq("operation", "parse_document")
        .not("draft_id", "is", null);
      if (jobsError) throw jobsError;
      const workspaceKey = deriveWorkspaceKey({
        secret: env.LIGHTRAG_WORKSPACE_SECRET,
        agentId: GLOBAL_AGENT_ID,
      });
      for (const job of jobs) await deleteRemoteParseJob(parser, workspaceKey, job.draft_id);
    },
    async purgeStorage() {
      for (const bucket of STORAGE_BUCKETS) {
        const paths = await listPrefix(unsafeDb, bucket, GLOBAL_LEGACY_SPACE);
        for (let index = 0; index < paths.length; index += 1000) {
          const { error } = await looseDb(unsafeDb)
            .storage.from(bucket)
            .remove(paths.slice(index, index + 1000));
          if (error) throw error;
        }
        await assertPrefixEmpty(unsafeDb, bucket, GLOBAL_LEGACY_SPACE);
      }
    },
    async purgeDatabase() {
      await deleteGlobalRows(unsafeDb);
      await purgeAuditRows(unsafeDb);
      for (const table of RESOURCE_TABLES) await assertNoRows(unsafeDb, table);
      const { count, error } = await looseDb(unsafeDb)
        .from("audit_events")
        .select("id", { count: "exact", head: true })
        .in("object_type", [...AUDIT_OBJECT_TYPES]);
      if (error) throw error;
      if ((count ?? 0) !== 0) throw new Error("CUTOVER_AUDIT_NOT_EMPTY");
    },
    async verifySchema() {
      const { data, error } = await looseDb(unsafeDb)
        .from("knowledge_spaces")
        .select("id,owner_scope,institution_id");
      if (error) throw error;
      const platform = data.filter(
        (row: { owner_scope: string; institution_id: string | null }) =>
          row.owner_scope === "platform" && row.institution_id === null,
      );
      if (
        platform.length !== 1 ||
        data.some((row: { id: string }) => row.id === GLOBAL_LEGACY_SPACE)
      ) {
        throw new Error("OWNER_SCOPED_SCHEMA_NOT_APPLIED");
      }
    },
    async verifyClean() {
      for (const table of RESOURCE_TABLES) await assertNoRows(unsafeDb, table);
      for (const bucket of STORAGE_BUCKETS)
        await assertPrefixEmpty(unsafeDb, bucket, GLOBAL_LEGACY_SPACE);
      const { count, error } = await looseDb(unsafeDb)
        .from("audit_events")
        .select("id", { count: "exact", head: true })
        .in("object_type", [...AUDIT_OBJECT_TYPES]);
      if (error) throw error;
      if ((count ?? 0) !== 0) throw new Error("CUTOVER_AUDIT_NOT_EMPTY");
    },
    async syntheticSmoke() {
      await syntheticSmoke(unsafeDb);
    },
  };
}

function phaseArgument(): string | undefined {
  const argument = process.argv.find((value) => value.startsWith("--phase="));
  return argument?.slice("--phase=".length);
}

export async function main(): Promise<void> {
  const phase = phaseArgument();
  if (phase && !(OWNER_SCOPED_CUTOVER_PHASES as readonly string[]).includes(phase)) {
    throw new Error(`CUTOVER_PHASE_INVALID:${phase}`);
  }
  const ports = createOwnerScopedCutoverPorts();
  const result = await runCutover({
    ports,
    ...(phase ? { phase: phase as OwnerScopedCutoverPhase } : {}),
  });
  console.log(JSON.stringify(result));
}

if (process.argv[1]?.endsWith("owner-scoped-resource-cutover.ts")) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Owner-scoped resource cutover failed");
    process.exitCode = 1;
  });
}
