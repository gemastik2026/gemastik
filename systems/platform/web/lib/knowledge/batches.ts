import "server-only";
import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { validateKnowledgeBatch, validateKnowledgeFile } from "./schema";
import { assertKnowledgeAdminAccess } from "./access";
import {
  canManageKnowledgeSpace,
  ensureKnowledgeSpaceForCreate,
  knowledgeStoragePath,
  loadKnowledgeSpaceById,
  type KnowledgeAuthorizationContext,
} from "./context";
import type { KnowledgeBatchResult, KnowledgeBatchDetail } from "./types";

export type CreateFileDraftInput = {
  context: KnowledgeAuthorizationContext;
  title: string;
  mimeType: string;
  byteSize: number;
  contentChecksum: string;
  storagePath: string;
  batchId?: string;
  sourceKind?: "file";
};

export type FileDraftPorts = {
  assertAccess(input: { context: KnowledgeAuthorizationContext; sourceId?: string }): Promise<void>;
  createDraft(input: {
    context: KnowledgeAuthorizationContext;
    batchId: string | null;
    createdBy: string;
    title: string;
    mimeType: string;
    byteSize: number;
    contentChecksum: string;
    storagePath: string;
    sourceKind: string;
  }): Promise<{ sourceId: string; draftId: string; jobId: string }>;
  countSourceRevisions(sourceId: string): Promise<number>;
};

type DraftRow = { source_id: string; draft_id: string; job_id: string };

function productionFileDraftPorts(): FileDraftPorts {
  return {
    async assertAccess({ context }) {
      await assertKnowledgeAdminAccess({ context });
    },
    async createDraft(input) {
      const supabase = createAdminSupabase();
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        name: string,
        args: Record<string, string | number | null>,
      ) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
      const { data, error } = await rpc("create_knowledge_file_draft", {
        p_actor_id: input.context.actorId,
        p_portal: input.context.portal,
        p_context_institution_id: input.context.contextInstitutionId,
        p_context_institution_slug: input.context.contextInstitutionSlug,
        p_batch_id: input.batchId,
        p_created_by: input.createdBy,
        p_title: input.title,
        p_mime: input.mimeType,
        p_size: input.byteSize,
        p_checksum: input.contentChecksum,
        p_path: input.storagePath,
        p_kind: input.sourceKind,
      });
      if (error || !data?.[0]) throw new Error(error?.message ?? "Gagal membuat draft.");
      const row = data[0] as unknown as DraftRow;
      return { sourceId: row.source_id, draftId: row.draft_id, jobId: row.job_id };
    },
    async countSourceRevisions(sourceId) {
      const supabase = createAdminSupabase();
      const { count, error } = await supabase
        .from("knowledge_source_revisions")
        .select("id", { count: "exact", head: true })
        .eq("source_id", sourceId);
      if (error) throw error;
      return count ?? 0;
    },
  };
}

export async function createFileDraft(
  input: CreateFileDraftInput,
  ports: FileDraftPorts = productionFileDraftPorts(),
): Promise<{ sourceId: string; draftId: string; revisionId: null; jobId: string }> {
  await ports.assertAccess({ context: input.context });
  const created = await ports.createDraft({
    context: input.context,
    batchId: input.batchId ?? null,
    createdBy: input.context.actorId,
    title: input.title,
    mimeType: input.mimeType,
    byteSize: input.byteSize,
    contentChecksum: input.contentChecksum,
    storagePath: input.storagePath,
    sourceKind: input.sourceKind ?? "file",
  });
  return { ...created, revisionId: null };
}

async function inspectKnowledgeFile(file: File): Promise<{
  bytes: Uint8Array;
  safeName: string;
  canonicalMediaType: string;
  checksum: string;
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_");

  if (ext === "pdf" && new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error("File PDF tidak valid.");
  }
  if (["png", "jpg", "jpeg", "webp"].includes(ext)) {
    if (ext === "png") {
      const header = new TextDecoder().decode(bytes.subarray(0, 8));
      if (!header.startsWith("\x89PNG")) throw new Error("File PNG tidak valid.");
    }
    if ((ext === "jpg" || ext === "jpeg") && bytes[0] !== 0xFF) throw new Error("File JPEG tidak valid.");
  }
  if (["txt", "md", "markdown", "html", "htm"].includes(ext)) {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch {
      throw new Error("File teks harus UTF-8.");
    }
  }
  if (["docx", "xlsx", "pptx"].includes(ext)) {
    const header = new TextDecoder().decode(bytes.subarray(0, 4));
    if (header !== "PK\u0003\u0004") throw new Error(`File .${ext} tidak valid.`);
  }

  const checksum = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
  const extToMime: Record<string, string> = {
    pdf: "application/pdf", txt: "text/plain", md: "text/markdown",
    markdown: "text/markdown", html: "text/html", htm: "text/html",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };

  return { bytes, safeName, canonicalMediaType: extToMime[ext] ?? "application/octet-stream", checksum };
}

export async function createFileBatch(input: {
  context: KnowledgeAuthorizationContext;
  files: File[];
}): Promise<KnowledgeBatchResult> {
  const { supabase } = await assertKnowledgeAdminAccess({ context: input.context });
  const validation = validateKnowledgeBatch(input.files);
  if (!validation.ok && !validation.errors) throw new Error(validation.error);

  const validFiles: { file: File; result: Awaited<ReturnType<typeof inspectKnowledgeFile>> }[] = [];
  const fileResults: KnowledgeBatchResult["files"] = [];

  for (const file of input.files) {
    const fileValidation = validateKnowledgeFile(file);
    if (!fileValidation.ok) {
      fileResults.push({ name: file.name, error: fileValidation.error });
      continue;
    }
    try {
      const result = await inspectKnowledgeFile(file);
      validFiles.push({ file, result });
    } catch (e) {
      fileResults.push({ name: file.name, error: e instanceof Error ? e.message : "File tidak dapat dibaca." });
    }
  }

  if (validFiles.length === 0) {
    return { batchId: "", files: fileResults };
  }

  const totalBytes = validFiles.reduce((s, { file }) => s + file.size, 0);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string | number | null>) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;

  const { data: batchData, error: batchError } = await rpc("create_knowledge_upload_batch", {
    p_actor_id: input.context.actorId,
    p_portal: input.context.portal,
    p_context_institution_id: input.context.contextInstitutionId,
    p_context_institution_slug: input.context.contextInstitutionSlug,
    p_file_count: validFiles.length,
    p_total_bytes: totalBytes,
  });

  if (batchError || !batchData?.[0]) throw new Error(batchError?.message ?? "Batch tidak dapat dibuat.");
  const batchId = batchData[0] as unknown as string;
  const space = await ensureKnowledgeSpaceForCreate(input.context);

  for (const { file, result } of validFiles) {
    const sourceId = crypto.randomUUID();
    const storagePath = knowledgeStoragePath(space, sourceId, `original/${crypto.randomUUID()}-${result.safeName}`);

    const { error: uploadError } = await supabase.storage
      .from("knowledge-files")
      .upload(storagePath, result.bytes, { contentType: result.canonicalMediaType, upsert: false });

    if (uploadError) {
      fileResults.push({ name: file.name, error: `Gagal mengunggah: ${uploadError.message}` });
      continue;
    }

    try {
      const draft = await createFileDraft({
        context: input.context,
        batchId,
        title: file.name.replace(/\.[^.]+$/, "").replace(/[_-]/g, " ").trim() || file.name,
        mimeType: result.canonicalMediaType,
        byteSize: file.size,
        contentChecksum: result.checksum,
        storagePath,
      }, productionFileDraftPorts());

      fileResults.push({ name: file.name, sourceId: draft.sourceId });
    } catch (e) {
      await supabase.storage.from("knowledge-files").remove([storagePath]).catch(() => undefined);
      fileResults.push({ name: file.name, error: e instanceof Error ? e.message : "Gagal memproses file." });
    }
  }

  await rpc("refresh_knowledge_batch_status", { p_batch_id: batchId }).catch(() => undefined);

  return { batchId, files: fileResults };
}

export async function getKnowledgeBatchDetail(input: {
  context: KnowledgeAuthorizationContext;
  batchId: string;
}): Promise<KnowledgeBatchDetail> {
  const { supabase } = await assertKnowledgeAdminAccess({ context: input.context });

  const { data: batch, error: batchError } = await supabase
    .from("knowledge_upload_batches")
    .select("*")
    .eq("id", input.batchId)
    .maybeSingle();

  if (batchError || !batch) throw new Error("Batch tidak ditemukan.");
  const space = await loadKnowledgeSpaceById(supabase, batch.knowledge_space_id);
  if (!space || !canManageKnowledgeSpace(input.context, space)) {
    throw new Error("Batch tidak ditemukan.");
  }
  if (batch.knowledge_space_id !== space.id) throw new Error("Batch tidak ditemukan.");

  const { data: drafts, error: draftsError } = await supabase
    .from("knowledge_parse_drafts")
    .select("id, source_id, review_status, error_code, error_message, knowledge_sources!inner(title, status)")
    .eq("batch_id", input.batchId);

  const { data: jobs } = await supabase
    .from("knowledge_jobs")
    .select("draft_id, progress")
    .in("draft_id", drafts?.map(d => d.id) ?? []);

  const jobProgress = new Map((jobs ?? []).map(j => [j.draft_id, j.progress]));

  return {
    batchId: input.batchId,
    aggregateStatus: batch.aggregate_status,
    fileCount: batch.file_count,
    totalBytes: batch.total_bytes,
    files: (drafts ?? []).map(d => ({
      sourceId: d.source_id,
      title: d.knowledge_sources?.title ?? "Unknown",
      sourceStatus: d.knowledge_sources?.status ?? "unknown",
      reviewStatus: d.review_status,
      progress: jobProgress.get(d.id) ?? null,
      error: d.error_code ? `${d.error_code}: ${d.error_message ?? ""}` : null,
    })),
  };
}
