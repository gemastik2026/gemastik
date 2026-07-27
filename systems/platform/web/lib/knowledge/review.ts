import "server-only";
import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sourceIdSchema } from "./schema";
import type { KnowledgeReviewDetail } from "./types";

const BUCKET = "knowledge-files";

async function assertActorAccess(actorId: string, institutionId: string) {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("institution_members")
    .select("user_id,status,role,institutions!inner(status),profiles!inner(disabled_at)")
    .eq("user_id", actorId).eq("institution_id", institutionId).eq("status", "active").eq("role", "institution_admin").maybeSingle();
  if (error || !data || data.institutions.status !== "active" || data.profiles.disabled_at !== null) {
    throw new Error("Akses instansi tidak valid.");
  }
  return supabase;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

export async function getKnowledgeReviewDetail(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<KnowledgeReviewDetail> {
  sourceIdSchema.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const { data: source, error: sourceError } = await supabase
    .from("knowledge_sources")
    .select("id, title, status, mime_type")
    .eq("id", input.sourceId)
    .eq("institution_id", input.institutionId)
    .single();

  if (sourceError || !source) throw new Error("Sumber tidak ditemukan.");

  const { data: revision } = await supabase
    .from("knowledge_source_revisions")
    .select("content_checksum")
    .eq("source_id", input.sourceId)
    .eq("institution_id", input.institutionId)
    .order("revision_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: drafts, error } = await supabase
    .from("knowledge_parse_drafts")
    .select("id, source_id, review_status, version, parser_version, pipeline_version, " +
      "parser_markdown_path, edited_markdown_path, parse_statistics, warnings, " +
      "error_code, error_message, approved_by, approved_at, final_markdown_path, " +
      "final_markdown_checksum, created_at")
    .eq("source_id", input.sourceId)
    .eq("institution_id", input.institutionId)
    .order("created_at", { ascending: false })
    .limit(1);

  if (error || !drafts?.[0]) throw new Error("Draft tidak ditemukan.");
  const d = drafts[0];

  let markdown: string | null = null;
  const markdownPath = (d as any).edited_markdown_path || (d as any).parser_markdown_path;
  if (markdownPath) {
    const { data: blob } = await supabase.storage.from(BUCKET).download(markdownPath);
    if (blob) markdown = new TextDecoder().decode(await blob.arrayBuffer());
  }

  return {
    sourceId: (d as any).source_id,
    draftId: (d as any).id,
    title: source.title,
    mediaType: source.mime_type ?? "application/pdf",
    reviewStatus: (d as any).review_status as KnowledgeReviewDetail["reviewStatus"],
    sourceStatus: source.status ?? "unknown",
    version: (d as any).version,
    markdown,
    originalPreviewUrl: `/workspace/placeholder/${input.institutionId}/knowledge/${input.sourceId}/original`,
    parserVersion: (d as any).parser_version,
    pipelineVersion: (d as any).pipeline_version,
    statistics: (d as any).parse_statistics as KnowledgeReviewDetail["statistics"],
    warnings: ((d as any).warnings as string[]) ?? [],
    error: (d as any).error_code ? { code: (d as any).error_code, message: (d as any).error_message ?? "" } : null,
    approvedAt: (d as any).approved_at,
    finalChecksum: (d as any).final_markdown_checksum,
    sourceChecksum: revision?.content_checksum ?? null,
  };
}

export async function saveKnowledgeDraft(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  draftId: string;
  markdown: string;
  expectedVersion: number;
}): Promise<{ newVersion: number }> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const normalized = input.markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const bytes = new TextEncoder().encode(normalized);
  if (bytes.byteLength > 20_971_520) throw new Error("Markdown terlalu besar.");

  const checksum = sha256(bytes);
  const nextVersion = input.expectedVersion + 1;
  const storagePath = `${input.institutionId}/${input.sourceId}/edited-v${nextVersion}-${checksum}.md`;

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, bytes, {
    contentType: "text/markdown",
    upsert: false,
  });
  if (uploadError) throw new Error(`Gagal menyimpan: ${uploadError.message}`);

  try {
    const rpc = supabase.rpc.bind(supabase) as unknown as
      (name: string, args: Record<string, string | number>) => Promise<{ data: unknown; error: { message: string } | null }>;

    const { data, error } = await rpc("save_knowledge_draft", {
      p_institution_id: input.institutionId,
      p_draft_id: input.draftId,
      p_edited_markdown_path: storagePath,
      p_expected_version: input.expectedVersion,
    });

    if (error) throw new Error(error.message);
    return { newVersion: data as number };
  } catch (error) {
    await supabase.storage.from(BUCKET).remove([storagePath]).catch(() => undefined);
    throw error;
  }
}

export async function resetKnowledgeDraft(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  draftId: string;
}): Promise<void> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string>) => Promise<{ error: { message: string } | null }>;

  const { error } = await rpc("reset_knowledge_draft", {
    p_institution_id: input.institutionId,
    p_draft_id: input.draftId,
  });
  if (error) throw new Error(error.message);
}

export async function rejectKnowledgeDraft(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  draftId: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string>) => Promise<{ error: { message: string } | null }>;

  const { error } = await rpc("reject_knowledge_draft", {
    p_institution_id: input.institutionId,
    p_draft_id: input.draftId,
    p_error_code: input.errorCode ?? "REJECTED_BY_ADMIN",
    p_error_message: input.errorMessage ?? "Draft ditolak.",
  });
  if (error) throw new Error(error.message);
}

export async function approveKnowledgeDraft(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  draftId: string;
  expectedVersion: number;
  markdown: string;
}): Promise<{ jobId: string; checksum: string }> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const normalized = input.markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const bytes = new TextEncoder().encode(normalized);
  const checksum = sha256(bytes);
  const storagePath = `${input.institutionId}/${input.sourceId}/final-${checksum}.md`;

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, bytes, {
    contentType: "text/markdown",
    upsert: false,
  });
  if (uploadError) throw new Error(`Gagal menyimpan: ${uploadError.message}`);

  try {
    const rpc = supabase.rpc.bind(supabase) as unknown as
      (name: string, args: Record<string, string | number>) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;

    const { data, error } = await rpc("approve_knowledge_draft", {
      p_institution_id: input.institutionId,
      p_actor_id: input.actorId,
      p_draft_id: input.draftId,
      p_expected_version: input.expectedVersion,
      p_final_markdown_checksum: checksum,
    });

    if (error) throw new Error(error.message);
    const result = data?.[0] as { job_id: string; revision_id: string; final_checksum: string } | undefined;
    if (!result) throw new Error("Gagal menyetujui draft.");
    return { jobId: result.job_id, checksum: result.final_checksum };
  } catch (error) {
    await supabase.storage.from(BUCKET).remove([storagePath]).catch(() => undefined);
    throw error;
  }
}

export async function reparseKnowledgeSource(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  contentChecksum: string;
}): Promise<{ draftId: string; jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string>) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;

  const { data, error } = await rpc("reparse_knowledge_source", {
    p_institution_id: input.institutionId,
    p_source_id: input.sourceId,
    p_content_checksum: input.contentChecksum,
  });

  if (error || !data?.[0]) throw new Error(error?.message ?? "Gagal memulai parsing ulang.");
  const result = data[0] as { draft_id: string; job_id: string };
  return { draftId: result.draft_id, jobId: result.job_id };
}

export async function retryKnowledgeParse(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<{ jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string>) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;

  const { data, error } = await rpc("retry_knowledge_parse", {
    p_institution_id: input.institutionId,
    p_source_id: input.sourceId,
  });

  if (error || !data?.[0]) throw new Error(error?.message ?? "Gagal mengulang parsing.");
  return { jobId: data[0] as unknown as string };
}

export async function retryKnowledgeIndex(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<{ jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);

  const rpc = supabase.rpc.bind(supabase) as unknown as
    (name: string, args: Record<string, string>) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;

  const { data, error } = await rpc("retry_knowledge_index", {
    p_institution_id: input.institutionId,
    p_source_id: input.sourceId,
  });

  if (error || !data?.[0]) throw new Error(error?.message ?? "Gagal mengulang indeks.");
  return { jobId: data[0] as unknown as string };
}
