import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { assertKnowledgeAdminAccess } from "./access";
import { GLOBAL_KNOWLEDGE_SPACE_ID, type KnowledgeAuthorizationContext } from "./context";
import { knowledgeEditSchema, sourceIdSchema } from "./schema";
import { createKnowledgeSnapshot, type KnowledgeSnapshot } from "./snapshots";
import type { KnowledgeSaveResult } from "./types";

export type SaveKnowledgeSourceInput = {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  expectedEditVersion: number;
  title: string;
  markdown: string;
};

export type KnowledgeEditingPorts = {
  assertAccess(input: { context: KnowledgeAuthorizationContext; sourceId: string }): Promise<void>;
  upload(input: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: "text/markdown";
    upsert: false;
  }): Promise<void>;
  save(input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    revisionId: string;
    expectedEditVersion: number;
    title: string;
    bucket: string;
    path: string;
    checksum: string;
  }): Promise<{ revision_id: string; edit_version: number; job_id: string }>;
  remove(input: { bucket: string; path: string }): Promise<void>;
  logCleanupFailure(input: {
    code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED";
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    revisionId: string;
  }): Promise<void>;
};

export async function uploadThenTransactKnowledgeSnapshot<T>(
  input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    snapshot: KnowledgeSnapshot;
    transact(snapshot: KnowledgeSnapshot): Promise<T>;
  },
  ports: Pick<KnowledgeEditingPorts, "upload" | "remove" | "logCleanupFailure">,
): Promise<T> {
  await ports.upload({
    bucket: input.snapshot.bucket,
    path: input.snapshot.path,
    bytes: input.snapshot.bytes,
    contentType: "text/markdown",
    upsert: false,
  });
  try {
    return await input.transact(input.snapshot);
  } catch (error) {
    try {
      await ports.remove({
        bucket: input.snapshot.bucket,
        path: input.snapshot.path,
      });
    } catch {
      await ports.logCleanupFailure({
        code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED",
        context: input.context,
        sourceId: input.sourceId,
        revisionId: input.snapshot.revisionId,
      }).catch(() => undefined);
    }
    throw error;
  }
}

type SaveRevisionRow = { revision_id: string; edit_version: number; job_id: string };
type KnowledgeRpcArgs = Record<string, string | number | null>;

function productionEditingPorts(): KnowledgeEditingPorts {
  return {
    async assertAccess(input) {
      await assertKnowledgeAdminAccess({
        context: input.context,
        sourceId: input.sourceId,
        requireActiveSource: true,
      });
    },
    async upload(input) {
      const supabase = createAdminSupabase();
      const { error } = await supabase.storage
        .from(input.bucket)
        .upload(input.path, input.bytes, {
          contentType: input.contentType,
          upsert: input.upsert,
        });
      if (error) throw new Error("SNAPSHOT_UPLOAD_FAILED");
    },
    async save(input) {
      const supabase = createAdminSupabase();
      // The local PostgREST auto-retries any RPC that raises SQLSTATE 40001
      // (serialization failure), which would hang forever on a version
      // conflict. Pre-check the source edit version so the conflict is
      // surfaced before the RPC while keeping the RPC authoritative.
      const { data: sourceRow, error: sourceError } = await supabase
        .from("knowledge_sources")
        .select("edit_version")
        .eq("id", input.sourceId)
        .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
        .maybeSingle();
      if (sourceError || !sourceRow) throw new Error("SNAPSHOT_SOURCE_NOT_FOUND");
      if (sourceRow.edit_version !== input.expectedEditVersion) {
        throw new Error(`VERSION_CONFLICT:${sourceRow.edit_version}`);
      }
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        name: string,
        args: KnowledgeRpcArgs,
      ) => Promise<{ data: SaveRevisionRow[] | null; error: { code?: string; message: string } | null }>;
      const { data, error } = await rpc("save_knowledge_source_revision", {
        p_actor_id: input.context.actorId,
        p_portal: input.context.portal,
        p_ctx_id: input.context.contextInstitutionId,
        p_ctx_slug: input.context.contextInstitutionSlug,
        p_source_id: input.sourceId,
        p_revision_id: input.revisionId,
        p_expected_edit_version: input.expectedEditVersion,
        p_title_snapshot: input.title,
        p_content_storage_bucket: input.bucket,
        p_content_storage_path: input.path,
        p_content_checksum: input.checksum,
      });
      if (error) throw Object.assign(new Error(error.message), { code: error.code ?? "RPC_FAILED" });
      const row = data?.[0];
      if (!row) throw new Error("SAVE_REVISION_NO_RESULT");
      return { revision_id: row.revision_id, edit_version: row.edit_version, job_id: row.job_id };
    },
    async remove(input) {
      const supabase = createAdminSupabase();
      const { error } = await supabase.storage.from(input.bucket).remove([input.path]);
      if (error) throw new Error("SNAPSHOT_REMOVE_FAILED");
    },
    async logCleanupFailure(input) {
      console.error(
        "[knowledge-snapshot]",
        input.code,
        input.context.portal,
        input.sourceId,
        input.revisionId,
      );
    },
  };
}

export async function saveKnowledgeSourceRevision(
  input: SaveKnowledgeSourceInput,
  ports: KnowledgeEditingPorts = productionEditingPorts(),
): Promise<KnowledgeSaveResult> {
  let parsed: { title: string; markdown: string };
  try {
    sourceIdSchema.parse(input.sourceId);
    if (!Number.isSafeInteger(input.expectedEditVersion) || input.expectedEditVersion < 0) {
      throw new Error("VALIDATION");
    }
    parsed = knowledgeEditSchema.parse({ title: input.title, markdown: input.markdown });
  } catch {
    return { error: { code: "VALIDATION", message: "Data yang dikirim tidak valid." } };
  }

  try {
    await ports.assertAccess({
      context: input.context,
      sourceId: input.sourceId,
    });
  } catch {
    return { error: { code: "UNAVAILABLE", message: "Sumber tidak tersedia." } };
  }

  const revisionId = crypto.randomUUID();
  const snapshot = createKnowledgeSnapshot({
    sourceId: input.sourceId,
    revisionId,
    markdown: parsed.markdown,
  });

  try {
    return await uploadThenTransactKnowledgeSnapshot({
      context: input.context,
      sourceId: input.sourceId,
      snapshot,
      async transact(current) {
        const saved = await ports.save({
          context: input.context,
          sourceId: input.sourceId,
          revisionId: current.revisionId,
          expectedEditVersion: input.expectedEditVersion,
          title: parsed.title,
          bucket: current.bucket,
          path: current.path,
          checksum: current.checksum,
        });
        return {
          revisionId: saved.revision_id,
          editVersion: saved.edit_version,
          jobId: saved.job_id,
          status: "indexing" as const,
        };
      },
    }, ports);
  } catch (error) {
    return mapKnowledgeSaveError(error);
  }
}

function mapKnowledgeSaveError(error: unknown): KnowledgeSaveResult {
  if (error instanceof Error) {
    const match = /^VERSION_CONFLICT:(\d+)$/.exec(error.message.trim());
    if (match) {
      const currentEditVersion = Number(match[1]);
      if (Number.isSafeInteger(currentEditVersion)) {
        return {
          error: {
            code: "VERSION_CONFLICT",
            message: "Konten berubah di sesi lain",
            currentEditVersion,
          },
        };
      }
    }
  }
  return { error: { code: "STORAGE", message: "Penyimpanan gagal." } };
}
