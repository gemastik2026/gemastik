import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import sanitizeHtml from "sanitize-html";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { appendAuditEvent } from "@/lib/audit/service";
import { stableFailureCode } from "@/lib/audit/sanitize";
import type { Json } from "@/lib/supabase/database.types";
import { normalizeKnowledgeMimeType, OFFICE_MEDIA_TYPES, sourceIdSchema, sourceTitle, sanitizePastedText, textSourceSchema, urlSourceSchema, validateKnowledgeFile } from "./schema";
import type { AdapterMediaType } from "@/lib/lightrag/contracts";
import {
  safeKnowledgePublicationEvent,
  scrapeAuditRecord,
  scrapeMetricLines,
  type KnowledgePublicationAction,
  type ScrapeAuditActionName,
  type ScrapeTelemetryEvent,
} from "@/lib/web-scraping/telemetry";
import type {
  KnowledgeIntakeListItem,
  KnowledgeItemDetailView,
  KnowledgePublicationState,
  KnowledgeSourceDetail,
  KnowledgeSourceListItem,
} from "./types";

const DETAIL_PREVIEW_LIMIT = 1_000;

const reviewableStatuses = new Set(["parsing", "awaiting_review", "rejected", "approved", "parse_failed"]);

const processingStateLabels: Record<string, string> = {
  uploaded: "Terunggah",
  parsing: "Memparsing",
  awaiting_review: "Menunggu review",
  rejected: "Ditolak",
  approved: "Disetujui",
  indexing: "Mengindeks",
  ready: "Siap",
  parse_failed: "Gagal parsing",
  index_failed: "Gagal mengindeks",
  pending: "Menunggu",
  processing: "Diproses",
  failed: "Gagal",
};

function safePreview(mediaType: string | null, text: string): KnowledgeItemDetailView["preview"] {
  const previewMediaType = mediaType === "text/markdown" ? "text/markdown" : "text/plain";
  return { mediaType: previewMediaType, text: text.slice(0, DETAIL_PREVIEW_LIMIT) };
}

const bucket = "knowledge-files";
const uuid = sourceIdSchema;
const publicationActionSchema = z.enum(["publish", "unpublish"]);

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

/** Removes files below a source prefix, retaining the supplied active path and
 * any immutable artifact referenced by knowledge_indexed_documents. */
export async function cleanupSourceStorageObjects(input: { prefix: string; currentStoragePath?: string; preservedPaths?: string[]; storage: StoragePort }): Promise<void> {
  const normalizedPrefix = input.prefix.replace(/\/+$/, "");
  if (input.currentStoragePath && !input.currentStoragePath.startsWith(`${normalizedPrefix}/`)) {
    throw new Error("Path file aktif berada di luar sumber.");
  }
  const preserved = new Set([
    ...(input.currentStoragePath ? [input.currentStoragePath] : []),
    ...(input.preservedPaths ?? []),
  ]);
  const obsoletePaths = (await listSourceStorageObjects(input.storage, normalizedPrefix))
    .filter((path) => !preserved.has(path));
  for (let start = 0; start < obsoletePaths.length; start += 1000) {
    const { error } = await input.storage.remove(obsoletePaths.slice(start, start + 1000));
    if (error) throw new Error(error.message);
  }
}

/** Called after isolated indexing to remove superseded file objects while
 * preserving the source's current storage path and every immutable artifact
 * referenced by knowledge_indexed_documents (needed for Unpublish/Publish). */
export async function cleanupSupersededSourceFiles(input: { institutionId: string; sourceId: string; activatedRevisionId: string }): Promise<void> {
  uuid.parse(input.institutionId); uuid.parse(input.sourceId); uuid.parse(input.activatedRevisionId);
  const supabase = createAdminSupabase();
  const { data: source, error } = await supabase.from("knowledge_sources")
    .select("storage_path,kind").eq("id", input.sourceId).eq("institution_id", input.institutionId).maybeSingle();
  if (error || !source || source.kind !== "file" || !source.storage_path) {
    throw new Error("Snapshot sumber belum aktif.");
  }
  const { data: indexedRows, error: indexedError } = await supabase.from("knowledge_indexed_documents")
    .select("artifact_storage_key").eq("source_id", input.sourceId).eq("institution_id", input.institutionId)
    .not("artifact_storage_key", "is", null);
  if (indexedError) throw new Error("Artefak terindeks tidak dapat dimuat.");
  await cleanupSourceStorageObjects({
    prefix: `${input.institutionId}/${input.sourceId}`,
    currentStoragePath: source.storage_path,
    preservedPaths: (indexedRows ?? [])
      .map((row) => row.artifact_storage_key)
      .filter((path): path is string => Boolean(path)),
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
  const { data, error } = await supabase.from("knowledge_sources").select("id,title,kind,status,updated_at").eq("institution_id", institutionId).eq("is_active", true).not("indexed_revision_id", "is", null).order("updated_at", { ascending: false });
  if (error) throw new Error("Sumber pengetahuan tidak dapat dimuat.");
  return data.map((source) => ({ id: source.id, title: source.title, kind: source.kind, status: source.status, updatedAt: source.updated_at }));
}

function logStableMetric(action: ScrapeAuditActionName, event: ScrapeTelemetryEvent): void {
  for (const line of scrapeMetricLines(action, event)) console.info(line);
}

/** Emits the allowlisted publication audit/metrics. Audit/metric failure never
 * rolls back the already committed publication transition; any logged failure
 * is reduced to a stable code. */
async function emitPublicationAudit(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
  action: KnowledgePublicationAction;
  toState: KnowledgePublicationState;
  outcome: "success" | "failure";
  failureCode?: string;
}): Promise<void> {
  const action: ScrapeAuditActionName = input.action === "publish" ? "knowledge.published" : "knowledge.unpublished";
  let event: ScrapeTelemetryEvent;
  try {
    event = safeKnowledgePublicationEvent({
      institutionId: input.institutionId,
      resourceId: input.sourceId,
      action: input.action,
      toState: input.toState,
      outcome: input.outcome,
      ...(input.failureCode ? { failureCode: input.failureCode } : {}),
    });
  } catch (error) {
    const code = stableFailureCode((error as { code?: string }).code) ?? "KNOWLEDGE_TELEMETRY_FAILED";
    console.error(`knowledge-publication telemetry rejected ${code}`);
    return;
  }
  try {
    await appendAuditEvent({
      institutionId: input.institutionId,
      actorId: input.actorId,
      action,
      objectType: "knowledge_source",
      objectId: input.sourceId,
      result: input.outcome,
      metadata: scrapeAuditRecord({ action, objectType: "knowledge_source", event }).metadata as Record<string, Json>,
    });
  } catch (error) {
    const code = stableFailureCode((error as { code?: string }).code) ?? "KNOWLEDGE_AUDIT_FAILED";
    console.error(`knowledge-publication audit append failed ${code}`);
  }
  logStableMetric(action, event);
}

export async function requestKnowledgePublication(input: {
  slug: string;
  actorId: string;
  sourceId: string;
  action: KnowledgePublicationAction;
  idempotencyKey: string;
}): Promise<{ sourceId: string; publicationState: KnowledgePublicationState; pendingAction: KnowledgePublicationAction | null }> {
  uuid.parse(input.sourceId);
  const action = publicationActionSchema.parse(input.action);
  const idempotencyKey = uuid.parse(input.idempotencyKey);
  const { actor, membership } = await requireInstitutionAdmin(input.slug);
  if (actor.id !== input.actorId) throw new Error("institution admin required");
  const supabase = createAdminSupabase();
  const requestChecksum = createHash("sha256")
    .update(JSON.stringify({ sourceId: input.sourceId, action }))
    .digest("hex");
  const { data, error } = await supabase.rpc("request_knowledge_publication", {
    actor_id: actor.id,
    target_institution_id: membership.institutionId,
    p_source_id: input.sourceId,
    p_action: action,
    idempotency_key: idempotencyKey,
    request_checksum: requestChecksum,
  });
  const toState: KnowledgePublicationState = action === "publish" ? "published" : "unpublished";
  if (error) {
    await emitPublicationAudit({
      actorId: actor.id,
      institutionId: membership.institutionId,
      sourceId: input.sourceId,
      action,
      toState,
      outcome: "failure",
      failureCode: "KNOWLEDGE_PUBLICATION_FAILED",
    });
    throw new Error(error.message);
  }
  const row = data?.[0] as {
    source_id: string;
    publication_state: KnowledgePublicationState;
    pending_action: KnowledgePublicationAction | null;
  } | undefined;
  if (!row) {
    await emitPublicationAudit({
      actorId: actor.id,
      institutionId: membership.institutionId,
      sourceId: input.sourceId,
      action,
      toState,
      outcome: "failure",
      failureCode: "KNOWLEDGE_PUBLICATION_FAILED",
    });
    throw new Error("KNOWLEDGE_PUBLICATION_FAILED");
  }
  await emitPublicationAudit({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId: input.sourceId,
    action,
    toState,
    outcome: "success",
  });
  return { sourceId: row.source_id, publicationState: row.publication_state, pendingAction: row.pending_action };
}

export function sanitizeKnowledgeHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "article", "section", "header", "footer", "h1", "h2", "h3", "h4",
      "h5", "h6", "p", "ul", "ol", "li", "blockquote", "pre", "code",
      "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "br",
      "a",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
    },
    transformTags: {
      a: (_tagName, attribs): { tagName: "a"; attribs: Record<string, string> } => {
        const href = typeof attribs.href === "string" ? attribs.href.trim() : "";
        if (!/^https?:\/\//i.test(href)) return { tagName: "a", attribs: {} };
        return { tagName: "a", attribs: { href, target: "_blank", rel: "noopener noreferrer" } };
      },
    },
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

type ItemSourceRow = {
  id: string;
  title: string;
  kind: KnowledgeSourceListItem["kind"];
  indexed_revision_id: string;
  active_revision_id: string | null;
  publication_action: KnowledgePublicationAction | null;
  publication_failure_code: string | null;
  updated_at: string;
  content_text: string | null;
};

type ItemProvenance = {
  sourceJob: { id: string; href: string } | null;
  sourceResultId: string | null;
  canonicalUrl: string | null;
  finalUrl: string | null;
  mediaType: string | null;
  excerpt: string | null;
};

function mapItemProvenance(row: ItemSourceRow, slug: string, web: Record<string, unknown> | null): ItemProvenance {
  if (!web || typeof web.job_id !== "string") {
    return { sourceJob: null, sourceResultId: null, canonicalUrl: null, finalUrl: null, mediaType: null, excerpt: null };
  }
  return {
    sourceJob: { id: web.job_id as string, href: `/workspace/${slug}/knowledge/web-scraping/jobs/${web.job_id as string}` },
    sourceResultId: (web.id as string | null) ?? null,
    canonicalUrl: (web.canonical_url as string | null) ?? null,
    finalUrl: (web.final_url as string | null) ?? null,
    mediaType: (web.media_type as string | null) ?? null,
    excerpt: (web.markdown_excerpt as string | null) ?? null,
  };
}

export async function getKnowledgeItemDetail(institutionId: string, sourceId: string): Promise<KnowledgeItemDetailView> {
  uuid.parse(institutionId); uuid.parse(sourceId);
  const supabase = createAdminSupabase();
  const [{ data: source, error: sourceError }, { data: institution }] = await Promise.all([
    supabase.from("knowledge_sources")
      .select("id,title,kind,indexed_revision_id,active_revision_id,publication_action,publication_failure_code,updated_at,content_text")
      .eq("id", sourceId).eq("institution_id", institutionId).not("indexed_revision_id", "is", null).maybeSingle(),
    supabase.from("institutions").select("slug").eq("id", institutionId).maybeSingle(),
  ]);
  if (sourceError || !source) throw new Error("Item pengetahuan tidak ditemukan.");
  const row = source as unknown as ItemSourceRow;
  const slug = institution && typeof institution === "object" && "slug" in institution
    ? String(institution.slug)
    : institutionId;

  const [{ data: revision, error: revisionError }, { data: indexedDoc }, { data: webResult }, { data: failureJob }] = await Promise.all([
    supabase.from("knowledge_source_revisions")
      .select("content_checksum,created_at").eq("id", row.indexed_revision_id).eq("institution_id", institutionId).maybeSingle(),
    supabase.from("knowledge_indexed_documents")
      .select("artifact_media_type,artifact_checksum").eq("revision_id", row.indexed_revision_id).eq("institution_id", institutionId).maybeSingle(),
    supabase.from("web_scrape_item_revisions")
      .select("id,job_id,canonical_url,final_url,markdown_excerpt,media_type")
      .eq("promoted_revision_id", row.indexed_revision_id).eq("knowledge_source_id", sourceId).eq("institution_id", institutionId).maybeSingle(),
    supabase.from("knowledge_publication_jobs")
      .select("failure_code,failure_summary").eq("source_id", sourceId).eq("institution_id", institutionId)
      .eq("status", "failed").order("completed_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (revisionError) throw new Error("Item pengetahuan tidak dapat dimuat.");

  const provenance = mapItemProvenance(row, slug, webResult ? (webResult as Record<string, unknown>) : null);
  const previewMediaType = provenance.mediaType === "text/markdown" ? "text/markdown" : "text/plain";
  const excerpt = provenance.excerpt ?? (row.content_text ? safePreview(null, row.content_text).text : "");
  const checksum = (revision?.content_checksum as string | null)
    ?? (indexedDoc?.artifact_checksum as string | null)
    ?? "";
  const activeRevisionId = (row.active_revision_id as string | null) ?? null;
  const failureCode = (row.publication_failure_code as string | null) ?? null;
  const failureSummary = failureJob && typeof failureJob === "object"
    ? String((failureJob as Record<string, unknown>).failure_summary ?? "")
    : "";

  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    publicationState: activeRevisionId ? "published" : "unpublished",
    pendingAction: row.publication_action ?? null,
    indexedRevisionId: row.indexed_revision_id,
    activeRevisionId,
    updatedAt: row.updated_at,
    checksum,
    indexedAt: (revision?.created_at as string | null) ?? row.updated_at,
    sourceJob: provenance.sourceJob,
    sourceResultId: provenance.sourceResultId,
    canonicalUrl: provenance.canonicalUrl,
    finalUrl: provenance.finalUrl,
    preview: { mediaType: previewMediaType, text: excerpt.slice(0, DETAIL_PREVIEW_LIMIT) },
    availableAction: activeRevisionId ? "unpublish" : "publish",
    publicationFailure: failureCode ? { code: failureCode, summary: failureSummary } : null,
  };
}

export async function getKnowledgeIntakeQueue(institutionId: string): Promise<KnowledgeIntakeListItem[]> {
  uuid.parse(institutionId);
  const supabase = createAdminSupabase();
  const [{ data: institution }, { data, error }] = await Promise.all([
    supabase.from("institutions").select("slug").eq("id", institutionId).maybeSingle(),
    supabase.from("knowledge_sources")
      .select("id,title,kind,status,updated_at")
      .eq("institution_id", institutionId)
      .eq("is_active", true)
      .is("indexed_revision_id", null)
      .in("kind", ["file", "text", "url"])
      .order("updated_at", { ascending: false })
      .limit(25),
  ]);
  if (error) throw new Error("Antrean intake tidak dapat dimuat.");
  const slug = institution && typeof institution === "object" && "slug" in institution
    ? String(institution.slug)
    : institutionId;
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const status = row.status as string;
    const reviewHref = reviewableStatuses.has(status) ? `/workspace/${slug}/knowledge/${row.id}/review` : null;
    return {
      id: row.id as string,
      title: row.title as string,
      kind: row.kind as KnowledgeIntakeListItem["kind"],
      processingState: processingStateLabels[status] ?? status,
      reviewHref,
      updatedAt: row.updated_at as string,
    };
  });
}
