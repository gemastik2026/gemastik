import "server-only";

import sanitizeHtml from "sanitize-html";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { normalizeKnowledgeMimeType, OFFICE_MEDIA_TYPES, sourceIdSchema, sourceTitle, sanitizePastedText, textSourceSchema, urlSourceSchema, validateKnowledgeFile } from "./schema";
import type { AdapterMediaType } from "@/lib/lightrag/contracts";
import type { KnowledgeSourceDetail, KnowledgeSourceListItem } from "./types";

const bucket = "knowledge-files";
const uuid = sourceIdSchema;

type LifecycleResult = { job_id: string };
type StorageEntry = { name: string; id: string | null };
type StoragePort = {
  list(path: string, options: { limit: number; offset: number }): Promise<{ data: StorageEntry[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ error: { message: string } | null }>;
};

function filename(value: string) {
  const cleaned = value.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "dokumen";
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function assertPdfHeader(bytes: Uint8Array): void {
  if (!hasPrefix(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    throw new Error("File PDF tidak dapat dibaca.");
  }
}

function assertImageSignature(bytes: Uint8Array, mimeType: AdapterMediaType): void {
  const valid =
    (mimeType === "image/png" && hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    (mimeType === "image/jpeg" && hasPrefix(bytes, [0xff, 0xd8, 0xff])) ||
    (mimeType === "image/webp" &&
      hasPrefix(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      hasPrefix(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]));
  if (!valid) throw new Error("File gambar tidak dapat dibaca.");
}

function assertZipSignature(bytes: Uint8Array): void {
  const valid =
    hasPrefix(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    hasPrefix(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    hasPrefix(bytes, [0x50, 0x4b, 0x07, 0x08]);
  if (!valid) throw new Error("File Office tidak dapat dibaca.");
}

function assertUtf8Text(bytes: Uint8Array): void {
  if (bytes.includes(0)) {
    throw new Error("File teks harus berupa UTF-8.");
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("File teks harus berupa UTF-8.");
  }
}

async function assertActorAccess(actorId: string, institutionId: string) {
  uuid.parse(actorId); uuid.parse(institutionId);
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("institution_members")
    .select("user_id,status,role,institutions!inner(status),profiles!inner(disabled_at)")
    .eq("user_id", actorId).eq("institution_id", institutionId).eq("status", "active").eq("role", "institution_admin").maybeSingle();
  if (error || !data || data.institutions.status !== "active" || data.profiles.disabled_at !== null) {
    throw new Error("Akses instansi tidak valid.");
  }
  return supabase;
}

async function inspectFile(file: File) {
  const validation = validateKnowledgeFile(file);
  if (!validation.ok) throw new Error(validation.error);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = normalizeKnowledgeMimeType(file);
  if (mimeType === "application/pdf") assertPdfHeader(bytes);
  else if (mimeType.startsWith("image/")) assertImageSignature(bytes, mimeType);
  else if (OFFICE_MEDIA_TYPES.has(mimeType)) assertZipSignature(bytes);
  else assertUtf8Text(bytes);
  return { bytes, pathName: filename(file.name), mimeType };
}

async function queueSourceIndex(supabase: ReturnType<typeof createAdminSupabase>, actorId: string, institutionId: string, sourceId: string) {
  const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, string>) => Promise<{ data: LifecycleResult[] | null; error: { message: string } | null }>;
  const { data, error } = await rpc("create_knowledge_revision", {
    actor_id: actorId, target_institution_id: institutionId, source_id: sourceId,
  });
  if (error || !data?.[0]) throw new Error(error?.message ?? "Sumber tidak dapat diproses.");
  return data[0];
}

async function retrySourceIndex(supabase: ReturnType<typeof createAdminSupabase>, actorId: string, institutionId: string, sourceId: string) {
  const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, string>) => Promise<{ data: LifecycleResult[] | null; error: { message: string } | null }>;
  const { data, error } = await rpc("retry_knowledge_source", {
    actor_id: actorId, target_institution_id: institutionId, source_id: sourceId,
  });
  if (error || !data?.[0]) throw new Error(error?.message ?? "Sumber tidak dapat diproses ulang.");
  return data[0];
}

async function removeObject(supabase: ReturnType<typeof createAdminSupabase>, path: string) {
  const { error } = await supabase.storage.from(bucket).remove([path]);
  if (error) throw new Error(error.message);
}

async function listSourceStorageObjects(storage: StoragePort, prefix: string): Promise<string[]> {
  const paths: string[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await storage.list(prefix, { limit: 1000, offset });
    if (error) throw new Error(error.message);
    const entries = data ?? [];
    for (const entry of entries) {
      const path = `${prefix}/${entry.name}`;
      if (entry.id === null) paths.push(...await listSourceStorageObjects(storage, path));
      else paths.push(path);
    }
    if (entries.length === 0) return paths;
    offset += entries.length;
  }
}

/** Removes files below a source prefix, retaining the supplied active path when present. */
export async function cleanupSourceStorageObjects(input: { prefix: string; currentStoragePath?: string; storage: StoragePort }): Promise<void> {
  const normalizedPrefix = input.prefix.replace(/\/+$/, "");
  if (input.currentStoragePath && !input.currentStoragePath.startsWith(`${normalizedPrefix}/`)) {
    throw new Error("Path file aktif berada di luar sumber.");
  }
  const obsoletePaths = (await listSourceStorageObjects(input.storage, normalizedPrefix))
    .filter((path) => path !== input.currentStoragePath);
  for (let start = 0; start < obsoletePaths.length; start += 1000) {
    const { error } = await input.storage.remove(obsoletePaths.slice(start, start + 1000));
    if (error) throw new Error(error.message);
  }
}

/** Called after successful activation to remove superseded file objects. */
export async function cleanupSupersededSourceFiles(input: { institutionId: string; sourceId: string; activatedRevisionId: string }): Promise<void> {
  uuid.parse(input.institutionId); uuid.parse(input.sourceId); uuid.parse(input.activatedRevisionId);
  const supabase = createAdminSupabase();
  const { data: source, error } = await supabase.from("knowledge_sources")
    .select("storage_path,kind,is_active,active_revision_id").eq("id", input.sourceId).eq("institution_id", input.institutionId).maybeSingle();
  if (error || !source || !source.is_active || source.kind !== "file" || !source.storage_path || source.active_revision_id !== input.activatedRevisionId) {
    throw new Error("Snapshot sumber belum aktif.");
  }
  await cleanupSourceStorageObjects({
    prefix: `${input.institutionId}/${input.sourceId}`,
    currentStoragePath: source.storage_path,
    storage: supabase.storage.from(bucket) as unknown as StoragePort,
  });
}

export async function createFileSource(input: { actorId: string; institutionId: string; title: string; file: File }): Promise<{ sourceId: string; jobId: string }> {
  const title = sourceTitle.parse(input.title);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const inspected = await inspectFile(input.file);
  const sourceId = crypto.randomUUID();
  const storagePath = `${input.institutionId}/${sourceId}/${inspected.pathName}`;
  const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, inspected.bytes, { contentType: inspected.mimeType, upsert: false });
  if (uploadError) throw new Error(`File tidak dapat diunggah: ${uploadError.message}`);
  let inserted = false;
  try {
    const { error } = await supabase.from("knowledge_sources").insert({
      id: sourceId, institution_id: input.institutionId, kind: "file", title, storage_path: storagePath,
      mime_type: inspected.mimeType, byte_size: input.file.size, created_by: input.actorId,
    });
    if (error) throw new Error(error.message);
    inserted = true;
    const lifecycle = await queueSourceIndex(supabase, input.actorId, input.institutionId, sourceId);
    return { sourceId, jobId: lifecycle.job_id };
  } catch (error) {
    if (inserted) await supabase.from("knowledge_sources").delete().eq("id", sourceId).eq("institution_id", input.institutionId);
    await removeObject(supabase, storagePath).catch(() => undefined);
    throw error;
  }
}

export async function createTextSource(input: { actorId: string; institutionId: string; title: string; text: string }): Promise<{ sourceId: string; jobId: string }> {
  const parsed = textSourceSchema.parse({ title: input.title, text: input.text });
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const sourceId = crypto.randomUUID();
  const { error } = await supabase.from("knowledge_sources").insert({
    id: sourceId, institution_id: input.institutionId, kind: "text", title: parsed.title,
    content_text: sanitizePastedText(parsed.text), created_by: input.actorId,
  });
  if (error) throw new Error(error.message);
  try {
    const lifecycle = await queueSourceIndex(supabase, input.actorId, input.institutionId, sourceId);
    return { sourceId, jobId: lifecycle.job_id };
  } catch (error) {
    await supabase.from("knowledge_sources").delete().eq("id", sourceId).eq("institution_id", input.institutionId);
    throw error;
  }
}

export async function createUrlSource(input: { actorId: string; institutionId: string; title: string; url: string }): Promise<{ sourceId: string; jobId: string }> {
  const parsed = urlSourceSchema.parse({ title: input.title, url: input.url });
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const sourceId = crypto.randomUUID();
  const { error } = await supabase.from("knowledge_sources").insert({
    id: sourceId, institution_id: input.institutionId, kind: "url", title: parsed.title,
    source_url: new URL(parsed.url).toString(), created_by: input.actorId,
  });
  if (error) throw new Error(error.message);
  try {
    const lifecycle = await queueSourceIndex(supabase, input.actorId, input.institutionId, sourceId);
    return { sourceId, jobId: lifecycle.job_id };
  } catch (error) {
    await supabase.from("knowledge_sources").delete().eq("id", sourceId).eq("institution_id", input.institutionId);
    throw error;
  }
}

export async function reindexSource(input: { actorId: string; institutionId: string; sourceId: string }): Promise<{ jobId: string }> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const lifecycle = await retrySourceIndex(supabase, input.actorId, input.institutionId, input.sourceId);
  return { jobId: lifecycle.job_id };
}

export async function replaceFileSource(input: { actorId: string; institutionId: string; sourceId: string; file: File }): Promise<{ jobId: string }> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const { data: source, error: sourceError } = await supabase.from("knowledge_sources").select("storage_path,kind").eq("id", input.sourceId).eq("institution_id", input.institutionId).eq("is_active", true).maybeSingle();
  if (sourceError || !source || source.kind !== "file" || !source.storage_path) throw new Error("Sumber file tidak ditemukan.");
  const inspected = await inspectFile(input.file);
  const nextPath = `${input.institutionId}/${input.sourceId}/${crypto.randomUUID()}-${inspected.pathName}`;
  const { error: uploadError } = await supabase.storage.from(bucket).upload(nextPath, inspected.bytes, { contentType: inspected.mimeType, upsert: false });
  if (uploadError) throw new Error(`File tidak dapat diunggah: ${uploadError.message}`);
  try {
    const { error } = await supabase.from("knowledge_sources").update({ storage_path: nextPath, mime_type: inspected.mimeType, byte_size: input.file.size, updated_at: new Date().toISOString() }).eq("id", input.sourceId).eq("institution_id", input.institutionId);
    if (error) throw new Error(error.message);
    const lifecycle = await queueSourceIndex(supabase, input.actorId, input.institutionId, input.sourceId);
    return { jobId: lifecycle.job_id };
  } catch (error) {
    await supabase.from("knowledge_sources").update({ storage_path: source.storage_path }).eq("id", input.sourceId).eq("institution_id", input.institutionId);
    await removeObject(supabase, nextPath).catch(() => undefined);
    throw error;
  }
}

export async function deleteSource(input: { actorId: string; institutionId: string; sourceId: string }): Promise<void> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const { data: source, error: sourceError } = await supabase.from("knowledge_sources").select("id").eq("id", input.sourceId).eq("institution_id", input.institutionId).eq("is_active", true).maybeSingle();
  if (sourceError || !source) throw new Error("Sumber tidak ditemukan.");
  const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, string>) => Promise<{ error: { message: string } | null }>;
  const { error } = await rpc("deactivate_knowledge_source", { actor_id: input.actorId, target_institution_id: input.institutionId, source_id: input.sourceId });
  if (error) throw new Error(error.message);
  try {
    await cleanupSourceStorageObjects({
      prefix: `${input.institutionId}/${input.sourceId}`,
      storage: supabase.storage.from(bucket) as unknown as StoragePort,
    });
  } catch (cleanupError) {
    const message = cleanupError instanceof Error ? cleanupError.message : "Kesalahan Storage tidak diketahui.";
    await supabase.from("audit_events").insert({ institution_id: input.institutionId, actor_id: input.actorId, action: "knowledge.object_cleanup_failed", object_type: "knowledge_source", object_id: input.sourceId, result: "failure", metadata: { message } });
    throw new Error(`Sumber dinonaktifkan, tetapi berkas tidak dapat dihapus: ${message}`);
  }
}

export async function getSourceFileUrl(input: { actorId: string; institutionId: string; sourceId: string }): Promise<{ signedUrl: string; expiresIn: 60 }> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.actorId, input.institutionId);
  const { data: source, error } = await supabase.from("knowledge_sources").select("storage_path,kind").eq("id", input.sourceId).eq("institution_id", input.institutionId).eq("is_active", true).maybeSingle();
  if (error || !source || source.kind !== "file" || !source.storage_path) throw new Error("File sumber tidak ditemukan.");
  const { data, error: signError } = await supabase.storage.from(bucket).createSignedUrl(source.storage_path, 60);
  if (signError || !data?.signedUrl) throw new Error(signError?.message ?? "URL file tidak dapat dibuat.");
  return { signedUrl: data.signedUrl, expiresIn: 60 };
}

export async function getKnowledgeSources(institutionId: string): Promise<KnowledgeSourceListItem[]> {
  uuid.parse(institutionId);
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("knowledge_sources").select("id,title,kind,status,updated_at").eq("institution_id", institutionId).eq("is_active", true).order("updated_at", { ascending: false });
  if (error) throw new Error("Sumber pengetahuan tidak dapat dimuat.");
  return data.map((source) => ({ id: source.id, title: source.title, kind: source.kind, status: source.status, updatedAt: source.updated_at }));
}

export function sanitizeKnowledgeHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "article", "section", "header", "footer", "h1", "h2", "h3", "h4",
      "h5", "h6", "p", "ul", "ol", "li", "blockquote", "pre", "code",
      "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "br",
    ],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
  });
}

export async function getKnowledgeSourceDetail(institutionId: string, sourceId: string): Promise<KnowledgeSourceDetail> {
  uuid.parse(institutionId); uuid.parse(sourceId);
  const supabase = createAdminSupabase();
  const { data: source, error } = await supabase.from("knowledge_sources").select("id,title,kind,status,updated_at,mime_type,byte_size,source_url,is_active,last_error").eq("id", sourceId).eq("institution_id", institutionId).maybeSingle();
  if (error || !source) throw new Error("Sumber tidak ditemukan di instansi ini.");
  const failure = source.last_error && typeof source.last_error === "object" && !Array.isArray(source.last_error) ? source.last_error as { code?: string; message?: string } : {};
  return { id: source.id, title: source.title, kind: source.kind, status: source.status, updatedAt: source.updated_at, mimeType: source.mime_type, byteSize: source.byte_size, sourceUrl: source.source_url, isActive: source.is_active, errorCode: failure.code ?? null, errorMessage: failure.message ?? null };
}
