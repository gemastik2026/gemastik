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
}) {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const mappings = [];
  for (const agentId of [...new Set(input.agentIds)].sort()) {
    const client = input.clientForAgent(agentId);
    const workspaceKey = deriveWorkspaceKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
    });
    const documentKey = deriveDocumentKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
    });
    const readiness = await client.getReadiness(workspaceKey, input.signal);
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
    const { data: mapping, error } = await input.db
      .from("lightrag_document_mappings")
      .select("id,workspace_key,document_key,content_checksum,pipeline_hash,state")
      .eq("workspace_key", workspaceKey)
      .eq("document_key", documentKey)
      .single();
    if (error) throw error;
    if (
      mapping.content_checksum !== contentChecksum ||
      mapping.pipeline_hash !== readiness.pipelineHash
    ) {
      throw Object.assign(new Error("PIPELINE_PROFILE_MISMATCH"), {
        code: "PIPELINE_PROFILE_MISMATCH",
        retryable: false,
      });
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
      mutationIdempotencyKey("insert", mapping.id, contentChecksum, readiness.pipelineHash),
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
        throw Object.assign(new Error(status.failure?.code ?? "PROCESSING_FAILED"), {
          code: status.failure?.code ?? "PROCESSING_FAILED",
          retryable: status.failure?.retryable ?? true,
        });
      }
      await pause(input.signal);
    }
    mappings.push({ ...mapping, contentChecksum, pipelineHash: readiness.pipelineHash });
  }

  await input.beforeActivate?.();

  const { error: activationError } = await input.db.rpc("activate_lightrag_revision", {
    job_id: input.jobId,
    worker_id: input.workerId,
    expected_mapping_ids: mappings.map((mapping) => mapping.id),
  });
  if (activationError) throw activationError;
  return mappings;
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
  await input.client.deleteDocument(
    input.mapping.workspace_key,
    input.mapping.document_key,
    mutationIdempotencyKey(
      "delete",
      input.mapping.id,
      input.mapping.content_checksum,
      input.mapping.pipeline_hash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(
      input.mapping.workspace_key,
      input.mapping.document_key,
      input.signal,
    );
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
  checksum: string,
  pipelineHash: string,
): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = createHash("sha256")
    .update(`${operation}:v1:${mappingId}:${checksum}:${pipelineHash}`)
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
