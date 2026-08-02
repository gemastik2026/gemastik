import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { deriveDocumentKey, deriveWorkspaceKey } from "./keys";
import type { AdapterMediaType, LightRagClient } from "./client";

const POLL_MS = 1_000;

function pause(signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, POLL_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function deleteRejectedDocument(input: {
  db: SupabaseClient<Database>;
  client: LightRagClient;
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
        .eq("id", input.mapping.id);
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
          .eq("id", input.mapping.id);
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
        .eq("id", input.mapping.id);
      if (error) throw error;
      return;
    }
    await pause(input.signal);
  }
}

export type MappingSummary = {
  id: string;
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
};

export async function indexRevisionForScopes(input: {
  db: SupabaseClient<Database>;
  clientForAgent(agentId: string): LightRagClient;
  workspaceSecret: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  jobId: string;
  workerId: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  agentIds: string[];
  signal: AbortSignal;
  beforeActivate?: () => Promise<void>;
}): Promise<{ activated: boolean; mappings: MappingSummary[] }> {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const mappings = [];
  for (const agentId of [...new Set(input.agentIds)].sort()) {
    const client = input.clientForAgent(agentId);
    const workspaceKey = deriveWorkspaceKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
    });
    const readiness = await client.getReadiness(workspaceKey, input.signal);
    const documentKey = deriveDocumentKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
      pipelineHash: readiness.pipelineHash,
      ingestionId: input.jobId,
    });
    const row = {
      institution_id: input.institutionId,
      agent_id: agentId,
      source_id: input.sourceId,
      revision_id: input.revisionId,
      workspace_key: workspaceKey,
      document_key: documentKey,
      content_checksum: contentChecksum,
      pipeline_hash: readiness.pipelineHash,
      state: "pending" as const,
    };
    const { error: insertError } = await input.db
      .from("lightrag_document_mappings")
      .insert(row);
    if (insertError && insertError.code !== "23505") throw insertError;
    let { data: selectedMapping, error } = await input.db
      .from("lightrag_document_mappings")
      .select("id,workspace_key,document_key,content_checksum,pipeline_hash,state,updated_at")
      .eq("workspace_key", workspaceKey)
      .eq("document_key", documentKey)
      .single();
    // Before pipeline-scoped document keys existed, a failed mapping could
    // already have been upgraded to the current profile under its legacy key.
    // Move that tombstoned mapping to the new key instead of creating a
    // duplicate logical mapping for the same agent/revision/profile.
    if (error?.code === "PGRST116" && insertError?.code === "23505") {
      const legacy = await input.db
        .from("lightrag_document_mappings")
        .select("id,workspace_key,document_key,content_checksum,pipeline_hash,state,updated_at")
        .eq("agent_id", agentId)
        .eq("revision_id", input.revisionId)
        .eq("pipeline_hash", readiness.pipelineHash)
        .single();
      if (!legacy.error && (legacy.data?.state === "deleted" || legacy.data?.state === "failed")) {
        const { error: migrateError } = await input.db
          .from("lightrag_document_mappings")
          .update({
            document_key: documentKey,
            state: "pending",
            adapter_status: {},
            last_error: null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", legacy.data.id)
          .eq("institution_id", input.institutionId);
        if (migrateError) throw migrateError;
        selectedMapping = { ...legacy.data, document_key: documentKey, state: "pending" };
        error = null;
      }
    }
    if (error) throw error;
    if (!selectedMapping) {
      throw new Error("LIGHTRAG_MAPPING_NOT_FOUND");
    }
    let mapping = selectedMapping;
    if (mapping.content_checksum !== contentChecksum) {
      throw Object.assign(new Error("PIPELINE_PROFILE_MISMATCH"), {
        code: "PIPELINE_PROFILE_MISMATCH",
        retryable: false,
      });
    }
    if (mapping.pipeline_hash !== readiness.pipelineHash) {
      // A failed, non-serving document can be safely re-indexed after a
      // controlled pipeline upgrade (for example, enabling the VLM role).
      // Delete the old adapter document first: its metadata is deliberately
      // immutable while active, so reusing it would be an idempotency conflict.
      if (mapping.state !== "failed" && mapping.state !== "pending") {
        throw Object.assign(new Error("PIPELINE_PROFILE_MISMATCH"), {
          code: "PIPELINE_PROFILE_MISMATCH",
          retryable: false,
        });
      }
      await client.deleteDocument(
        workspaceKey,
        documentKey,
        mutationIdempotencyKey("delete", mapping.id, documentKey, mapping.content_checksum, mapping.pipeline_hash),
        input.signal,
      );
      for (;;) {
        const status = await client.getDocument(workspaceKey, documentKey, input.signal);
        if (status.status === "deleted") break;
        if (status.status === "failed") {
          throw Object.assign(new Error("DELETE_FAILED"), { code: "DELETE_FAILED", retryable: true });
        }
        await pause(input.signal);
      }
      const { error: replacementError } = await input.db
        .from("lightrag_document_mappings")
        .update({
          pipeline_hash: readiness.pipelineHash,
          state: "pending",
          adapter_status: {},
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", mapping.id)
        .eq("institution_id", input.institutionId);
      if (replacementError) throw replacementError;
      mapping = { ...mapping, pipeline_hash: readiness.pipelineHash, state: "pending" };
    }

    await client.uploadDocument(
      workspaceKey,
      {
        documentKey,
        filename: documentKey,
        mediaType: input.mediaType,
        contentChecksum,
        pipelineHash: readiness.pipelineHash,
      },
      input.bytes,
      mutationIdempotencyKey(
        "insert",
        mapping.id,
        documentKey,
        contentChecksum,
        readiness.pipelineHash,
        mapping.updated_at,
      ),
      input.signal,
    );
    for (;;) {
      const status = await client.getDocument(workspaceKey, documentKey, input.signal);
      await input.db.from("lightrag_document_mappings").update({
        state: status.status,
        adapter_status: status,
        last_error: status.failure,
        updated_at: new Date().toISOString(),
      }).eq("id", mapping.id).eq("institution_id", input.institutionId);
      if (status.status === "processed") break;
      if (status.status === "failed") {
        const processingError = Object.assign(
          new Error(status.failure?.code ?? "PROCESSING_FAILED"),
          {
            code: status.failure?.code ?? "PROCESSING_FAILED",
            retryable: status.failure?.retryable ?? true,
          },
        );
        // A failed LightRAG pipeline can leave chunks or graph entities behind
        // even though the mapping is not eligible to serve. Purge that partial
        // document before allowing a retry; otherwise later queries can cite
        // the rejected revision and the citation gate must discard the whole
        // answer.
        await deleteRejectedDocument({
          db: input.db,
          client,
          mapping: {
            id: mapping.id,
            workspace_key: workspaceKey,
            document_key: documentKey,
            content_checksum: contentChecksum,
            pipeline_hash: readiness.pipelineHash,
          },
          signal: input.signal,
        });
        throw processingError;
      }
      await pause(input.signal);
    }
    mappings.push({
      id: mapping.id,
      workspaceKey,
      documentKey,
      contentChecksum,
      pipelineHash: readiness.pipelineHash,
    });
  }

  await input.beforeActivate?.();

  const { data: activated, error: activationError } = await input.db.rpc(
    "activate_lightrag_revision",
    {
      job_id: input.jobId,
      worker_id: input.workerId,
      expected_mapping_ids: mappings.map((mapping) => mapping.id),
    },
  );
  if (activationError) throw activationError;
  return { activated: activated === true, mappings };
}

export async function deleteMappedDocument(input: {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  jobId: string;
  workerId: string;
  mapping: {
    id: string;
    institution_id: string;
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
      ),
      input.signal,
    );
  } catch (error: unknown) {
    const err = error as { code?: string };
    if (err.code === "NOT_FOUND") return;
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
      if (err.code === "NOT_FOUND") return;
      throw error;
    }
    if (status.status === "deleted") break;
    if (status.status === "failed") {
      throw Object.assign(new Error("DELETE_FAILED"), { code: "DELETE_FAILED", retryable: true });
    }
    await pause(input.signal);
  }
  const { error } = await input.db.rpc("complete_lightrag_document_delete", {
    job_id: input.jobId,
    worker_id: input.workerId,
    mapping_id: input.mapping.id,
  });
  if (error) throw error;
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
    .update([
      operation,
      "v2",
      mappingId,
      documentKey,
      checksum,
      pipelineHash,
      ...(generation ? [generation] : []),
    ].join(":"))
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
