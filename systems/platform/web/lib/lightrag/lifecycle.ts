import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import {
  deriveDocumentKey,
  deriveKnowledgeIndexDocumentKey,
  deriveKnowledgeIndexWorkspaceKey,
  deriveWorkspaceKey,
} from "./keys";
import type { AdapterMediaType, LightRagClient } from "./client";

const POLL_MS = 1_000;
const REMOTE_STATUS_TRANSIENT_ERROR_GRACE_POLLS = 60;

export type IndexedDocument = {
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
};

export type ServingMapping = IndexedDocument & {
  id: string;
  agentId: string;
  state: "processed";
};

export type DeletedServingMapping = Pick<ServingMapping, "id" | "agentId"> & {
  state: "deleted";
};

export type IndexRevisionWithoutServingInput = {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  workspaceSecret: string;
  spaceId: string;
  sourceId: string;
  revisionId: string;
  ingestionId: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  signal: AbortSignal;
};

export type StageRevisionForServingScopesInput = {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  workspaceSecret: string;
  spaceId: string;
  sourceId: string;
  revisionId: string;
  publicationJobId: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  signal: AbortSignal;
};

export type DeleteRevisionFromServingScopesInput = {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  spaceId: string;
  mappings: ServingMapping[];
  publicationJobId: string;
  signal: AbortSignal;
};

/** Resolves the storage owner prefix ("platform" or the institution id) for a
 * Knowledge Space. There is no global prefix or fallback. */
async function loadOwnerPrefix(db: SupabaseClient<Database>, spaceId: string): Promise<string> {
  const { data, error } = await db
    .from("knowledge_spaces")
    .select("owner_scope,institution_id")
    .eq("id", spaceId)
    .single();
  if (error) throw new Error("KNOWLEDGE_SPACE_NOT_FOUND");
  if (data.owner_scope === "platform") return "platform";
  if (!data.institution_id) throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  return data.institution_id;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("ABORTED");
}

function pause(signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, POLL_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function documentIdentityMismatch(contentChecksum: string, pipelineHash: string) {
  return Object.assign(new Error("DOCUMENT_IDENTITY_MISMATCH"), {
    code: "DOCUMENT_IDENTITY_MISMATCH",
    retryable: false,
    contentChecksum,
    pipelineHash,
  });
}

async function waitForIndexedDocument(input: {
  client: LightRagClient;
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
  signal: AbortSignal;
}): Promise<IndexedDocument> {
  let transientErrorPolls = 0;
  for (;;) {
    let status;
    try {
      status = await input.client.getDocument(input.workspaceKey, input.documentKey, input.signal);
      transientErrorPolls = 0;
    } catch (error) {
      // The adapter registers the document before enqueueing its background
      // ingestion, so a just-uploaded document can briefly be absent from
      // the status store. The status endpoint can also be temporarily
      // unavailable while the adapter is admitting the ingestion. Treat
      // both as transient, but keep a bounded grace period for genuine
      // failures.
      const code = (error as { code?: string }).code;
      const transient =
        code === "NOT_FOUND" ||
        code === "DEPENDENCY_UNAVAILABLE" ||
        code === "ADAPTER_REQUEST_FAILED";
      if (!transient || transientErrorPolls >= REMOTE_STATUS_TRANSIENT_ERROR_GRACE_POLLS) {
        throw error;
      }
      transientErrorPolls += 1;
      await pause(input.signal);
      continue;
    }
    if (
      status.contentChecksum !== input.contentChecksum ||
      status.pipelineHash !== input.pipelineHash
    ) {
      throw documentIdentityMismatch(input.contentChecksum, input.pipelineHash);
    }
    if (status.status === "processed") {
      return {
        workspaceKey: input.workspaceKey,
        documentKey: input.documentKey,
        contentChecksum: input.contentChecksum,
        pipelineHash: input.pipelineHash,
      };
    }
    if (status.status === "failed") {
      throw Object.assign(new Error(status.failure?.code ?? "PROCESSING_FAILED"), {
        code: status.failure?.code ?? "PROCESSING_FAILED",
        retryable: status.failure?.retryable ?? true,
      });
    }
    await pause(input.signal);
  }
}

async function deleteRejectedDocument(input: {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  spaceId: string;
  publicationJobId?: string;
  mapping: {
    id: string;
    workspace_key: string;
    document_key: string;
    content_checksum: string;
    pipeline_hash: string;
  };
  signal: AbortSignal;
}) {
  try {
    await input.client.deleteDocument(
      input.mapping.workspace_key,
      input.mapping.document_key,
      mutationIdempotencyKey(
        "delete",
        input.mapping.id,
        input.mapping.document_key,
        input.mapping.content_checksum,
        input.mapping.pipeline_hash,
        input.publicationJobId,
      ),
      input.signal,
    );
  } catch (error: unknown) {
    const err = error as { code?: string };
    if (err.code === "NOT_FOUND") {
      const { error: updateError } = await input.db
        .from("lightrag_document_mappings")
        .update({
          state: "deleted",
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", input.mapping.id)
        .eq("knowledge_space_id", input.spaceId);
      if (updateError) throw updateError;
      return;
    }
    throw error;
  }

  for (;;) {
    let status;
    try {
      status = await input.client.getDocument(
        input.mapping.workspace_key,
        input.mapping.document_key,
        input.signal,
      );
    } catch (error: unknown) {
      const err = error as { code?: string };
      if (err.code === "NOT_FOUND") {
        const { error: updateError } = await input.db
          .from("lightrag_document_mappings")
          .update({
            state: "deleted",
            deleted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", input.mapping.id)
          .eq("knowledge_space_id", input.spaceId);
        if (updateError) throw updateError;
        return;
      }
      throw error;
    }
    if (status.status === "deleted") {
      const { error } = await input.db
        .from("lightrag_document_mappings")
        .update({
          state: "deleted",
          adapter_status: status,
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", input.mapping.id)
        .eq("knowledge_space_id", input.spaceId);
      if (error) throw error;
      return;
    }
    await pause(input.signal);
  }
}

export async function deleteMappedDocument(input: {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  jobId: string;
  workerId: string;
  mapping: {
    id: string;
    workspace_key: string;
    document_key: string;
    content_checksum: string;
    pipeline_hash: string;
  };
  signal: AbortSignal;
}) {
  const completeDeletion = async () => {
    const { error } = await input.db.rpc("complete_lightrag_document_delete", {
      job_id: input.jobId,
      worker_id: input.workerId,
      mapping_id: input.mapping.id,
    });
    if (error) throw error;
  };

  try {
    await input.client.deleteDocument(
      input.mapping.workspace_key,
      input.mapping.document_key,
      mutationIdempotencyKey(
        "delete",
        input.mapping.id,
        input.mapping.document_key,
        input.mapping.content_checksum,
        input.mapping.pipeline_hash,
      ),
      input.signal,
    );
  } catch (error: unknown) {
    const err = error as { code?: string };
    if (err.code === "NOT_FOUND") {
      await completeDeletion();
      return;
    }
    throw error;
  }
  for (;;) {
    let status;
    try {
      status = await input.client.getDocument(
        input.mapping.workspace_key,
        input.mapping.document_key,
        input.signal,
      );
    } catch (error: unknown) {
      const err = error as { code?: string };
      if (err.code === "NOT_FOUND") {
        await completeDeletion();
        return;
      }
      throw error;
    }
    if (status.status === "deleted") break;
    if (status.status === "failed") {
      throw Object.assign(new Error("DELETE_FAILED"), { code: "DELETE_FAILED", retryable: true });
    }
    await pause(input.signal);
  }
  await completeDeletion();
}

export async function indexDocumentWithoutServing(input: {
  client: LightRagClient;
  workspaceKey: string;
  documentKey: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  signal: AbortSignal;
  /** A worker retry generation prevents a failed adapter mutation from
   * poisoning every later retry with the same idempotency result. */
  mutationGeneration?: string;
}): Promise<IndexedDocument> {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const readiness = await input.client.getReadiness(input.workspaceKey, input.signal);
  const pipelineHash = readiness.pipelineHash;
  if (input.mutationGeneration) {
    try {
      const existing = await input.client.getDocument(
        input.workspaceKey,
        input.documentKey,
        input.signal,
      );
      if (existing.contentChecksum !== contentChecksum || existing.pipelineHash !== pipelineHash) {
        throw documentIdentityMismatch(contentChecksum, pipelineHash);
      }
      if (existing.status === "processed") {
        return {
          workspaceKey: input.workspaceKey,
          documentKey: input.documentKey,
          contentChecksum,
          pipelineHash,
        };
      }
      if (existing.status !== "failed" && existing.status !== "deleted") {
        return await waitForIndexedDocument({
          client: input.client,
          workspaceKey: input.workspaceKey,
          documentKey: input.documentKey,
          contentChecksum,
          pipelineHash,
          signal: input.signal,
        });
      }
    } catch (error: unknown) {
      const code = (error as { code?: string }).code;
      if (code !== "NOT_FOUND") throw error;
    }
  }
  try {
    await input.client.uploadDocument(
      input.workspaceKey,
      {
        documentKey: input.documentKey,
        filename: input.documentKey,
        mediaType: input.mediaType,
        contentChecksum,
        pipelineHash,
      },
      input.bytes,
      mutationIdempotencyKey(
        "insert",
        input.documentKey,
        input.documentKey,
        contentChecksum,
        pipelineHash,
        input.mutationGeneration,
      ),
      input.signal,
    );
  } catch (error: unknown) {
    const err = error as { code?: string };
    if (err.code !== "IDEMPOTENCY_CONFLICT") throw error;
    try {
      return await waitForIndexedDocument({
        client: input.client,
        workspaceKey: input.workspaceKey,
        documentKey: input.documentKey,
        contentChecksum,
        pipelineHash,
        signal: input.signal,
      });
    } catch (existingError: unknown) {
      if ((existingError as { code?: string }).code === "NOT_FOUND") throw error;
      throw existingError;
    }
  }
  return waitForIndexedDocument({
    client: input.client,
    workspaceKey: input.workspaceKey,
    documentKey: input.documentKey,
    contentChecksum,
    pipelineHash,
    signal: input.signal,
  });
}

/** Indexes approved bytes without publishing: writes the immutable artifact
 * once, indexes into the Space-isolated non-serving workspace, records the
 * service-only knowledge_indexed_documents row, and sets indexed_revision_id
 * while leaving active_revision_id null. */
export async function indexRevisionWithoutServing(
  input: IndexRevisionWithoutServingInput,
): Promise<IndexedDocument> {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const ownerPrefix = await loadOwnerPrefix(input.db, input.spaceId);
  const storageKey = `${ownerPrefix}/${input.sourceId}/indexed/${input.revisionId}/${contentChecksum}`;
  const { error: uploadError } = await input.db.storage
    .from("knowledge-files")
    .upload(storageKey, input.bytes, { contentType: input.mediaType, upsert: true });
  if (uploadError) throw uploadError;

  const workspaceKey = deriveKnowledgeIndexWorkspaceKey({
    secret: input.workspaceSecret,
    spaceKey: input.spaceId,
  });
  const documentKey = deriveKnowledgeIndexDocumentKey({
    secret: input.workspaceSecret,
    spaceKey: input.spaceId,
    sourceId: input.sourceId,
    revisionId: input.revisionId,
  });
  const indexed = await indexDocumentWithoutServing({
    client: input.client,
    workspaceKey,
    documentKey,
    mediaType: input.mediaType,
    bytes: input.bytes,
    signal: input.signal,
  });
  if (indexed.contentChecksum !== contentChecksum) {
    throw Object.assign(new Error("INDEX_CHECKSUM_MISMATCH"), {
      code: "INDEX_CHECKSUM_MISMATCH",
      retryable: false,
    });
  }

  const { error: insertError } = await input.db.from("knowledge_indexed_documents").insert({
    knowledge_space_id: input.spaceId,
    source_id: input.sourceId,
    revision_id: input.revisionId,
    workspace_key: indexed.workspaceKey,
    document_key: indexed.documentKey,
    content_checksum: indexed.contentChecksum,
    pipeline_hash: indexed.pipelineHash,
    artifact_bucket: "knowledge-files",
    artifact_storage_key: storageKey,
    artifact_media_type: input.mediaType,
    artifact_checksum: contentChecksum,
  });
  if (insertError && insertError.code !== "23505") throw insertError;

  const { error: updateError } = await input.db
    .from("knowledge_sources")
    .update({ indexed_revision_id: input.revisionId, updated_at: new Date().toISOString() })
    .eq("id", input.sourceId)
    .eq("knowledge_space_id", input.spaceId);
  if (updateError) throw updateError;

  return indexed;
}

/** Stages the exact artifact bytes in the global-agent serving workspace for
 * every requested agent scope, polling each adapter document to processed.
 * Returns the processed serving mappings for complete_knowledge_publish. */
export async function stageRevisionForServingScopes(
  input: StageRevisionForServingScopesInput,
): Promise<ServingMapping[]> {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const agentId = GLOBAL_AGENT_ID;
  const workspaceKey = deriveWorkspaceKey({
    secret: input.workspaceSecret,
    agentId,
  });
  const readiness = await input.client.getReadiness(workspaceKey, input.signal);
  const pipelineHash = readiness.pipelineHash;
  const ownerPrefix = await loadOwnerPrefix(input.db, input.spaceId);
  const documentKey = deriveDocumentKey({
    secret: input.workspaceSecret,
    spaceKey: ownerPrefix,
    sourceId: input.sourceId,
    revisionId: input.revisionId,
    pipelineHash,
    ingestionId: input.publicationJobId,
  });

  const row = {
    knowledge_space_id: input.spaceId,
    agent_id: agentId,
    source_id: input.sourceId,
    revision_id: input.revisionId,
    workspace_key: workspaceKey,
    document_key: documentKey,
    content_checksum: contentChecksum,
    pipeline_hash: pipelineHash,
    state: "pending" as const,
  };
  const { error: insertError } = await input.db.from("lightrag_document_mappings").insert(row);
  if (insertError && insertError.code !== "23505") throw insertError;

  const { data: mapping, error } = await input.db
    .from("lightrag_document_mappings")
    .select("id,workspace_key,document_key,content_checksum,pipeline_hash")
    .eq("knowledge_space_id", input.spaceId)
    .eq("agent_id", GLOBAL_AGENT_ID)
    .eq("workspace_key", workspaceKey)
    .eq("document_key", documentKey)
    .single();
  if (error) throw error;
  if (mapping.content_checksum !== contentChecksum) {
    throw Object.assign(new Error("PIPELINE_PROFILE_MISMATCH"), {
      code: "PIPELINE_PROFILE_MISMATCH",
      retryable: false,
    });
  }

  try {
    await input.client.uploadDocument(
      workspaceKey,
      {
        documentKey,
        filename: documentKey,
        mediaType: input.mediaType,
        contentChecksum,
        pipelineHash,
      },
      input.bytes,
      mutationIdempotencyKey(
        "insert",
        mapping.id,
        documentKey,
        contentChecksum,
        pipelineHash,
        input.publicationJobId,
      ),
      input.signal,
    );
  } catch (uploadError: unknown) {
    if ((uploadError as { code?: string }).code !== "IDEMPOTENCY_CONFLICT") throw uploadError;
  }
  for (;;) {
    const status = await input.client.getDocument(workspaceKey, documentKey, input.signal);
    if (status.contentChecksum !== contentChecksum || status.pipelineHash !== pipelineHash) {
      throw documentIdentityMismatch(contentChecksum, pipelineHash);
    }
    await input.db
      .from("lightrag_document_mappings")
      .update({
        state: status.status,
        adapter_status: status,
        last_error: status.failure,
        updated_at: new Date().toISOString(),
      })
      .eq("id", mapping.id)
      .eq("knowledge_space_id", input.spaceId);
    if (status.status === "processed") break;
    if (status.status === "failed") {
      await deleteRejectedDocument({
        db: input.db,
        client: input.client,
        spaceId: input.spaceId,
        publicationJobId: input.publicationJobId,
        mapping: {
          id: mapping.id,
          workspace_key: workspaceKey,
          document_key: documentKey,
          content_checksum: contentChecksum,
          pipeline_hash: pipelineHash,
        },
        signal: input.signal,
      });
      throw Object.assign(new Error(status.failure?.code ?? "PROCESSING_FAILED"), {
        code: status.failure?.code ?? "PROCESSING_FAILED",
        retryable: status.failure?.retryable ?? true,
      });
    }
    await pause(input.signal);
  }

  return [
    {
      id: mapping.id,
      agentId,
      workspaceKey,
      documentKey,
      contentChecksum,
      pipelineHash,
      state: "processed",
    },
  ];
}

async function markMappingDeleted(
  db: SupabaseClient<Database>,
  spaceId: string,
  mapping: Pick<ServingMapping, "id">,
  adapterStatus?: unknown,
) {
  const row: Record<string, unknown> = {
    state: "deleted",
    deleted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (adapterStatus !== undefined) row.adapter_status = adapterStatus;
  const { error } = await db
    .from("lightrag_document_mappings")
    .update(row as never)
    .eq("id", mapping.id)
    .eq("knowledge_space_id", spaceId);
  if (error) throw error;
}

/** Deletes the current active revision's serving mappings and confirms remote
 * deletion before returning, so complete_knowledge_unpublish can commit. */
export async function deleteRevisionFromServingScopes(
  input: DeleteRevisionFromServingScopesInput,
): Promise<DeletedServingMapping[]> {
  const deleted: DeletedServingMapping[] = [];
  for (const mapping of input.mappings) {
    if (mapping.agentId !== GLOBAL_AGENT_ID) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    const client = input.client;
    let remoteGone = false;
    try {
      await client.deleteDocument(
        mapping.workspaceKey,
        mapping.documentKey,
        mutationIdempotencyKey(
          "delete",
          mapping.id,
          mapping.documentKey,
          mapping.contentChecksum,
          mapping.pipelineHash,
          input.publicationJobId,
        ),
        input.signal,
      );
    } catch (error: unknown) {
      const err = error as { code?: string };
      if (err.code !== "NOT_FOUND") throw error;
      remoteGone = true;
    }
    if (remoteGone) {
      await markMappingDeleted(input.db, input.spaceId, mapping);
      deleted.push({ id: mapping.id, agentId: mapping.agentId, state: "deleted" });
      continue;
    }
    for (;;) {
      let status;
      try {
        status = await client.getDocument(mapping.workspaceKey, mapping.documentKey, input.signal);
      } catch (error: unknown) {
        const err = error as { code?: string };
        if (err.code === "NOT_FOUND") {
          await markMappingDeleted(input.db, input.spaceId, mapping);
          break;
        }
        throw error;
      }
      if (status.status === "deleted") {
        await markMappingDeleted(input.db, input.spaceId, mapping, status);
        break;
      }
      if (status.status === "failed") {
        throw Object.assign(new Error("DELETE_FAILED"), { code: "DELETE_FAILED", retryable: true });
      }
      await pause(input.signal);
    }
    deleted.push({ id: mapping.id, agentId: mapping.agentId, state: "deleted" });
  }
  return deleted;
}

export function mutationIdempotencyKey(
  operation: "insert" | "delete",
  mappingId: string,
  documentKey: string,
  checksum: string,
  pipelineHash: string,
  generation?: string,
): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = createHash("sha256")
    .update(
      [
        operation,
        "v2",
        mappingId,
        documentKey,
        checksum,
        pipelineHash,
        ...(generation ? [generation] : []),
      ].join(":"),
    )
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
