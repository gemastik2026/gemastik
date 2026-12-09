import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import sanitizeHtml from "sanitize-html";
import { apiServerRequest } from "@/lib/api/server-request";
import {
  DEFAULT_PAGE_SIZE,
  pageMeta,
  parsePageParam,
  type PageMeta,
} from "@/lib/management/pagination";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { appendAuditEvent } from "@/lib/audit/writer";
import { stableFailureCode } from "@/lib/audit/sanitize";
import type { Json } from "@/lib/supabase/database.types";
import {
  normalizeKnowledgeMimeType,
  OFFICE_MEDIA_TYPES,
  sourceIdSchema,
  sourceTitle,
  sanitizePastedText,
  textSourceSchema,
  urlSourceSchema,
  validateKnowledgeFile,
} from "./schema";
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
import { assertKnowledgeAdminAccess } from "./access";
import {
  ensureKnowledgeSpaceForCreate,
  knowledgeStoragePath,
  loadKnowledgeSpaceForResource,
  type KnowledgeAuthorizationContext,
} from "./context";
import { createKnowledgeSnapshot } from "./snapshots";
import { createFileDraft } from "./batches";
import { resourceCacheTags } from "@/lib/resources/cache";
import { cleanupSourceStorageObjects } from "./storage-cleanup";

export { cleanupSourceStorageObjects, cleanupSupersededSourceFiles } from "./storage-cleanup";

const DETAIL_PREVIEW_LIMIT = 1_000;

const reviewableStatuses = new Set([
  "parsing",
  "awaiting_review",
  "rejected",
  "approved",
  "parse_failed",
]);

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
  return {
    mediaType: previewMediaType,
    text: previewMediaType === "text/markdown" ? text : text.slice(0, DETAIL_PREVIEW_LIMIT),
  };
}

async function loadIndexedArtifactText(
  supabase: ReturnType<typeof createAdminSupabase>,
  indexedDoc: {
    artifact_bucket?: string | null;
    artifact_storage_key?: string | null;
    artifact_media_type?: string | null;
  } | null,
): Promise<string> {
  const artifactBucket = indexedDoc?.artifact_bucket;
  if (
    (artifactBucket !== "knowledge-files" && artifactBucket !== "web-scrape-files") ||
    !indexedDoc?.artifact_storage_key ||
    !["text/markdown", "text/plain"].includes(indexedDoc.artifact_media_type ?? "")
  )
    return "";
  try {
    const { data, error } = await supabase.storage
      .from(artifactBucket)
      .download(indexedDoc.artifact_storage_key);
    if (error) return "";
    return new TextDecoder().decode(await data.arrayBuffer());
  } catch {
    return "";
  }
}

const bucket = "knowledge-files";
const uuid = sourceIdSchema;
const publicationActionSchema = z.enum(["publish", "unpublish"]);

type LifecycleResult = { job_id: string };

function filename(value: string) {
  const cleaned = value
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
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
    (mimeType === "image/png" &&
      hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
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

async function assertActorAccess(context: KnowledgeAuthorizationContext) {
  return (await assertKnowledgeAdminAccess({ context })).supabase;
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

function contextRpcArgs(context: KnowledgeAuthorizationContext): Record<string, string | null> {
  return {
    p_actor_id: context.actorId,
    p_portal: context.portal,
    p_context_institution_id: context.contextInstitutionId,
    p_context_institution_slug: context.contextInstitutionSlug,
  };
}

async function removeObject(supabase: ReturnType<typeof createAdminSupabase>, path: string) {
  const { error } = await supabase.storage.from(bucket).remove([path]);
  if (error) throw new Error(error.message);
}

export async function createFileSource(input: {
  context: KnowledgeAuthorizationContext;
  title: string;
  file: File;
}): Promise<{ sourceId: string; jobId: string }> {
  const title = sourceTitle.parse(input.title);
  const supabase = await assertActorAccess(input.context);
  const space = await ensureKnowledgeSpaceForCreate(input.context);
  const inspected = await inspectFile(input.file);
  const sourceId = crypto.randomUUID();
  const storagePath = knowledgeStoragePath(space, sourceId, `original/${inspected.pathName}`);
  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, inspected.bytes, { contentType: inspected.mimeType, upsert: false });
  if (uploadError) throw new Error(`File tidak dapat diunggah: ${uploadError.message}`);
  let inserted = false;
  try {
    const draft = await createFileDraft({
      title,
      context: input.context,
      mimeType: inspected.mimeType,
      byteSize: input.file.size,
      contentChecksum: createHash("sha256").update(inspected.bytes).digest("hex"),
      storagePath,
    });
    inserted = true;
    return { sourceId: draft.sourceId, jobId: draft.jobId };
  } catch (error) {
    if (inserted)
      await supabase
        .from("knowledge_sources")
        .delete()
        .eq("id", sourceId)
        .eq("knowledge_space_id", space.id);
    await removeObject(supabase, storagePath).catch(() => undefined);
    throw error;
  }
}

export async function createTextSource(input: {
  context: KnowledgeAuthorizationContext;
  title: string;
  text: string;
}): Promise<{ sourceId: string; jobId: string }> {
  const parsed = textSourceSchema.parse({ title: input.title, text: input.text });
  const supabase = await assertActorAccess(input.context);
  const space = await ensureKnowledgeSpaceForCreate(input.context);
  const sourceId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const markdown = sanitizePastedText(parsed.text);
  const snapshot = createKnowledgeSnapshot({ space, sourceId, revisionId, markdown });
  await supabase.storage
    .from(bucket)
    .upload(snapshot.path, snapshot.bytes, { contentType: "text/markdown", upsert: false });
  try {
    const rpc = supabase.rpc.bind(supabase) as unknown as (
      name: string,
      args: Record<string, string | null>,
    ) => Promise<{ data: LifecycleResult[] | null; error: { message: string } | null }>;
    const { data, error } = await rpc("create_knowledge_text_source_with_snapshot", {
      ...contextRpcArgs(input.context),
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: parsed.title,
      p_original_text: markdown,
      p_bucket: snapshot.bucket,
      p_path: snapshot.path,
      p_checksum: snapshot.checksum,
    });
    if (error || !data?.[0]) throw new Error(error?.message ?? "Sumber tidak dapat diproses.");
    return { sourceId, jobId: data[0].job_id };
  } catch (error) {
    await supabase.storage
      .from(bucket)
      .remove([snapshot.path])
      .catch(() => undefined);
    throw error;
  }
}

export async function createUrlSource(input: {
  context: KnowledgeAuthorizationContext;
  title: string;
  url: string;
}): Promise<{ sourceId: string; jobId: string }> {
  const parsed = urlSourceSchema.parse({ title: input.title, url: input.url });
  const supabase = await assertActorAccess(input.context);
  const space = await ensureKnowledgeSpaceForCreate(input.context);
  const sourceId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const snapshot = createKnowledgeSnapshot({ space, sourceId, revisionId, markdown: "" });
  await supabase.storage
    .from(bucket)
    .upload(snapshot.path, snapshot.bytes, { contentType: "text/markdown", upsert: false });
  try {
    const rpc = supabase.rpc.bind(supabase) as unknown as (
      name: string,
      args: Record<string, string | null>,
    ) => Promise<{ data: LifecycleResult[] | null; error: { message: string } | null }>;
    const { data, error } = await rpc("create_knowledge_url_source_with_snapshot", {
      ...contextRpcArgs(input.context),
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: parsed.title,
      p_source_url: new URL(parsed.url).toString(),
      p_bucket: snapshot.bucket,
      p_path: snapshot.path,
      p_checksum: snapshot.checksum,
    });
    if (error || !data?.[0]) throw new Error(error?.message ?? "Sumber tidak dapat diproses.");
    return { sourceId, jobId: data[0].job_id };
  } catch (error) {
    await supabase.storage
      .from(bucket)
      .remove([snapshot.path])
      .catch(() => undefined);
    throw error;
  }
}

export async function reindexSource(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  contentChecksum: string;
}): Promise<{ jobId: string }> {
  uuid.parse(input.sourceId);
  const contentChecksum = input.contentChecksum;
  if (!/^[0-9a-f]{64}$/.test(contentChecksum)) {
    throw new Error("KNOWLEDGE_SOURCE_CHECKSUM_INVALID");
  }
  const { supabase } = await assertKnowledgeAdminAccess({
    context: input.context,
    sourceId: input.sourceId,
    requireActiveSource: true,
  });
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, string | null>,
  ) => Promise<{ data: LifecycleResult[] | null; error: { message: string } | null }>;
  const { data, error } = await rpc("reparse_knowledge_source", {
    ...contextRpcArgs(input.context),
    p_source_id: input.sourceId,
    p_checksum: contentChecksum,
  });
  if (error || !data?.[0]) throw new Error(error?.message ?? "Sumber tidak dapat diproses ulang.");
  return { jobId: data[0].job_id };
}

export async function replaceFileSource(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  file: File;
}): Promise<{ jobId: string }> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.context);
  const space = await loadKnowledgeSpaceForResource({
    context: input.context,
    sourceId: input.sourceId,
  });
  const { data: source, error: sourceError } = await supabase
    .from("knowledge_sources")
    .select("storage_path,kind")
    .eq("id", input.sourceId)
    .eq("knowledge_space_id", space.id)
    .eq("is_active", true)
    .maybeSingle();
  if (sourceError || !source || source.kind !== "file" || !source.storage_path)
    throw new Error("Sumber file tidak ditemukan.");
  const inspected = await inspectFile(input.file);
  const nextPath = knowledgeStoragePath(
    space,
    input.sourceId,
    `original/${crypto.randomUUID()}-${inspected.pathName}`,
  );
  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(nextPath, inspected.bytes, { contentType: inspected.mimeType, upsert: false });
  if (uploadError) throw new Error(`File tidak dapat diunggah: ${uploadError.message}`);
  try {
    const { error } = await supabase
      .from("knowledge_sources")
      .update({
        storage_path: nextPath,
        mime_type: inspected.mimeType,
        byte_size: input.file.size,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.sourceId)
      .eq("knowledge_space_id", space.id);
    if (error) throw new Error(error.message);
    return await reindexSource({
      context: input.context,
      sourceId: input.sourceId,
      contentChecksum: createHash("sha256").update(inspected.bytes).digest("hex"),
    });
  } catch (error) {
    await supabase
      .from("knowledge_sources")
      .update({ storage_path: source.storage_path })
      .eq("id", input.sourceId)
      .eq("knowledge_space_id", space.id);
    await removeObject(supabase, nextPath).catch(() => undefined);
    throw error;
  }
}

export async function deleteSource(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
}): Promise<void> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.context);
  const space = await loadKnowledgeSpaceForResource({
    context: input.context,
    sourceId: input.sourceId,
  });
  const { data: source, error: sourceError } = await supabase
    .from("knowledge_sources")
    .select("id")
    .eq("id", input.sourceId)
    .eq("knowledge_space_id", space.id)
    .eq("is_active", true)
    .maybeSingle();
  if (sourceError || !source) throw new Error("Sumber tidak ditemukan.");
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, string>,
  ) => Promise<{ error: { message: string } | null }>;
  const { error } = await rpc("deactivate_knowledge_source", {
    ...contextRpcArgs(input.context),
    p_source_id: input.sourceId,
  });
  if (error) throw new Error(error.message);
  try {
    await cleanupSourceStorageObjects({
      prefix: knowledgeStoragePath(space, input.sourceId, "").replace(/\/+$/, ""),
      storage: supabase.storage.from(bucket),
    });
  } catch (cleanupError) {
    const message =
      cleanupError instanceof Error ? cleanupError.message : "Kesalahan Storage tidak diketahui.";
    await appendAuditEvent({
      actorId: input.context.actorId,
      actorKind: input.context.management.kind,
      action: "knowledge.object_cleanup_failed",
      objectType: "knowledge_source",
      objectId: input.sourceId,
      result: "failure",
      metadata: {
        message,
        portal: input.context.portal,
        context_institution_slug: input.context.contextInstitutionSlug,
      },
      ownerScope: space.ownerScope,
      institutionId: space.institutionId,
      cacheTags: resourceCacheTags({
        domain: "knowledge",
        ownerScope: space.ownerScope,
        institutionId: space.institutionId,
        resourceId: input.sourceId,
      }),
    }).catch(() => undefined);
    throw new Error(`Sumber dinonaktifkan, tetapi berkas tidak dapat dihapus: ${message}`);
  }
}

export async function getSourceFileUrl(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
}): Promise<{ signedUrl: string; expiresIn: 60 }> {
  uuid.parse(input.sourceId);
  const supabase = await assertActorAccess(input.context);
  const space = await loadKnowledgeSpaceForResource({
    context: input.context,
    sourceId: input.sourceId,
  });
  const { data: source, error } = await supabase
    .from("knowledge_sources")
    .select("storage_path,kind")
    .eq("id", input.sourceId)
    .eq("knowledge_space_id", space.id)
    .eq("is_active", true)
    .maybeSingle();
  if (error || !source || source.kind !== "file" || !source.storage_path)
    throw new Error("File sumber tidak ditemukan.");
  const { data, error: signError } = await supabase.storage
    .from(bucket)
    .createSignedUrl(source.storage_path, 60);
  if (signError || !data.signedUrl)
    throw new Error(signError?.message ?? "URL file tidak dapat dibuat.");
  return { signedUrl: data.signedUrl, expiresIn: 60 };
}

export async function getKnowledgeSources(spaceId: string): Promise<KnowledgeSourceListItem[]> {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("knowledge_sources")
    .select("id,title,kind,status,updated_at")
    .eq("knowledge_space_id", spaceId)
    .eq("is_active", true)
    .not("indexed_revision_id", "is", null)
    .order("updated_at", { ascending: false });
  if (error) throw new Error("Sumber pengetahuan tidak dapat dimuat.");
  return data.map((source) => ({
    id: source.id,
    title: source.title,
    kind: source.kind,
    status: source.status,
    updatedAt: source.updated_at,
  }));
}

function logStableMetric(action: ScrapeAuditActionName, event: ScrapeTelemetryEvent): void {
  for (const line of scrapeMetricLines(action, event)) console.info(line);
}

/** Emits the allowlisted publication audit/metrics. Audit/metric failure never
 * rolls back the already committed publication transition; any logged failure
 * is reduced to a stable code. The row is owner-aware: ownerScope and
 * institutionId describe the TARGET source's Space owner, so a Platform admin
 * publishing an institution-owned source records the actual owner. */
async function emitPublicationAudit(input: {
  context: KnowledgeAuthorizationContext;
  actorId: string;
  sourceId: string;
  action: KnowledgePublicationAction;
  toState: KnowledgePublicationState;
  outcome: "success" | "failure";
  failureCode?: string;
  ownerScope: "platform" | "institution";
  ownerInstitutionId: string | null;
}): Promise<void> {
  const action: ScrapeAuditActionName =
    input.action === "publish" ? "knowledge.published" : "knowledge.unpublished";
  let event: ScrapeTelemetryEvent;
  try {
    event = safeKnowledgePublicationEvent({
      institutionId: input.ownerInstitutionId,
      resourceId: input.sourceId,
      action: input.action,
      toState: input.toState,
      outcome: input.outcome,
      ...(input.failureCode ? { failureCode: input.failureCode } : {}),
    });
  } catch (error) {
    const code =
      stableFailureCode((error as { code?: string }).code) ?? "KNOWLEDGE_TELEMETRY_FAILED";
    console.error(`knowledge-publication telemetry rejected ${code}`);
    return;
  }
  try {
    await appendAuditEvent({
      actorId: input.actorId,
      actorKind: input.context.management.kind,
      action,
      objectType: "knowledge_source",
      objectId: input.sourceId,
      result: input.outcome,
      metadata: scrapeAuditRecord({ action, objectType: "knowledge_source", event })
        .metadata as Record<string, Json>,
      ownerScope: input.ownerScope,
      institutionId: input.ownerInstitutionId,
      cacheTags: resourceCacheTags({
        domain: "knowledge",
        ownerScope: input.ownerScope,
        institutionId: input.ownerInstitutionId,
        resourceId: input.sourceId,
      }),
    });
  } catch (error) {
    const code = stableFailureCode((error as { code?: string }).code) ?? "KNOWLEDGE_AUDIT_FAILED";
    console.error(`knowledge-publication audit append failed ${code}`);
  }
  logStableMetric(action, event);
}

export async function requestKnowledgePublication(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  action: KnowledgePublicationAction;
  idempotencyKey: string;
}): Promise<{
  sourceId: string;
  publicationState: KnowledgePublicationState;
  pendingAction: KnowledgePublicationAction | null;
}> {
  uuid.parse(input.sourceId);
  const action = publicationActionSchema.parse(input.action);
  uuid.parse(input.idempotencyKey);
  const { supabase, source, space } = await assertKnowledgeAdminAccess({
    context: input.context,
    sourceId: input.sourceId,
    requireActiveSource: true,
  });
  const toState: KnowledgePublicationState = action === "publish" ? "published" : "unpublished";
  const targetOwner = (): {
    ownerScope: "platform" | "institution";
    ownerInstitutionId: string | null;
  } => {
    if (space) {
      return { ownerScope: space.ownerScope, ownerInstitutionId: space.institutionId };
    }
    return input.context.management.kind === "platform_admin"
      ? { ownerScope: "platform", ownerInstitutionId: null }
      : { ownerScope: "institution", ownerInstitutionId: input.context.contextInstitutionId };
  };
  if (!source) {
    await emitPublicationAudit({
      context: input.context,
      actorId: input.context.actorId,
      sourceId: input.sourceId,
      action,
      toState,
      outcome: "failure",
      failureCode: "KNOWLEDGE_PUBLICATION_FAILED",
      ...targetOwner(),
    });
    throw new Error("KNOWLEDGE_PUBLICATION_FAILED");
  }
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, string | number | null>,
  ) => Promise<{ data: string | null; error: { message: string } | null }>;
  const rpcName =
    action === "publish" ? "request_knowledge_publication" : "request_knowledge_unpublication";
  const { data, error } = await rpc(rpcName, {
    ...contextRpcArgs(input.context),
    p_source_id: input.sourceId,
    p_expected_version: source.edit_version,
    p_idempotency_key: input.idempotencyKey,
  });
  if (error || !data) {
    await emitPublicationAudit({
      context: input.context,
      actorId: input.context.actorId,
      sourceId: input.sourceId,
      action,
      toState,
      outcome: "failure",
      failureCode: "KNOWLEDGE_PUBLICATION_FAILED",
      ...targetOwner(),
    });
    throw new Error(error?.message ?? "KNOWLEDGE_PUBLICATION_FAILED");
  }
  await emitPublicationAudit({
    context: input.context,
    actorId: input.context.actorId,
    sourceId: input.sourceId,
    action,
    toState,
    outcome: "success",
    ...targetOwner(),
  });
  const { data: refreshed, error: refreshError } = await supabase
    .from("knowledge_sources")
    .select("active_revision_id,publication_action")
    .eq("id", input.sourceId)
    .maybeSingle();
  if (refreshError || !refreshed) throw new Error("KNOWLEDGE_PUBLICATION_FAILED");
  return {
    sourceId: input.sourceId,
    publicationState: refreshed.active_revision_id ? "published" : "unpublished",
    pendingAction: refreshed.publication_action ?? null,
  };
}

export function sanitizeKnowledgeHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "article",
      "section",
      "header",
      "footer",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "strong",
      "em",
      "br",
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

export async function getKnowledgeSourceDetail(
  context: KnowledgeAuthorizationContext,
  sourceId: string,
): Promise<KnowledgeSourceDetail> {
  uuid.parse(sourceId);
  const { supabase, space } = await assertKnowledgeAdminAccess({ context, sourceId });
  if (!space) throw new Error("Sumber tidak ditemukan di instansi ini.");
  const { data: source, error } = await supabase
    .from("knowledge_sources")
    .select(
      "id,title,kind,status,updated_at,mime_type,byte_size,source_url,is_active,last_error,edit_version,latest_revision_id,active_revision_id",
    )
    .eq("id", sourceId)
    .eq("knowledge_space_id", space.id)
    .maybeSingle();
  if (error || !source) throw new Error("Sumber tidak ditemukan di instansi ini.");
  const failure =
    source.last_error && typeof source.last_error === "object" && !Array.isArray(source.last_error)
      ? (source.last_error as { code?: string; message?: string })
      : {};
  return {
    id: source.id,
    title: source.title,
    kind: source.kind,
    status: source.status,
    updatedAt: source.updated_at,
    mimeType: source.mime_type,
    byteSize: source.byte_size,
    sourceUrl: source.source_url,
    isActive: source.is_active,
    errorCode: failure.code ?? null,
    errorMessage: failure.message ?? null,
    editVersion: source.edit_version,
    latestRevisionId: source.latest_revision_id,
    activeRevisionId: source.active_revision_id,
    latestRevision: null,
    activeRevision: null,
    latestJob: null,
    reviewAvailable: false,
    contentState: "content_unavailable",
    markdown: null,
  };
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

function mapItemProvenance(
  row: ItemSourceRow,
  basePath: string,
  web: Record<string, unknown> | null,
): ItemProvenance {
  if (!web || typeof web.job_id !== "string") {
    return {
      sourceJob: null,
      sourceResultId: null,
      canonicalUrl: null,
      finalUrl: null,
      mediaType: null,
      excerpt: null,
    };
  }
  return {
    sourceJob: { id: web.job_id, href: `${basePath}/web-scraping/jobs/${web.job_id}` },
    sourceResultId: (web.id as string | null) ?? null,
    canonicalUrl: (web.canonical_url as string | null) ?? null,
    finalUrl: (web.final_url as string | null) ?? null,
    mediaType: (web.media_type as string | null) ?? null,
    excerpt: (web.markdown_excerpt as string | null) ?? null,
  };
}

export async function getKnowledgeItemDetail(
  context: KnowledgeAuthorizationContext,
  sourceId: string,
): Promise<KnowledgeItemDetailView> {
  uuid.parse(sourceId);
  const { supabase, space } = await assertKnowledgeAdminAccess({ context, sourceId });
  if (!space) throw new Error("Item pengetahuan tidak ditemukan.");
  const [{ data: source, error: sourceError }] = await Promise.all([
    supabase
      .from("knowledge_sources")
      .select(
        "id,title,kind,indexed_revision_id,active_revision_id,publication_action,publication_failure_code,updated_at,content_text",
      )
      .eq("id", sourceId)
      .eq("knowledge_space_id", space.id)
      .not("indexed_revision_id", "is", null)
      .maybeSingle(),
  ]);
  if (sourceError || !source) throw new Error("Item pengetahuan tidak ditemukan.");
  const row = source;
  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;

  const [
    { data: revision, error: revisionError },
    { data: indexedDoc },
    { data: webResult },
    { data: publicationJob },
  ] = await Promise.all([
    supabase
      .from("knowledge_source_revisions")
      .select("content_checksum,created_at")
      .eq("id", row.indexed_revision_id)
      .eq("knowledge_space_id", space.id)
      .maybeSingle(),
    supabase
      .from("knowledge_indexed_documents")
      .select("artifact_bucket,artifact_storage_key,artifact_media_type,artifact_checksum")
      .eq("revision_id", row.indexed_revision_id)
      .eq("knowledge_space_id", space.id)
      .maybeSingle(),
    supabase
      .from("web_scrape_item_revisions")
      .select("id,job_id,canonical_url,final_url,markdown_excerpt,media_type")
      .eq("promoted_revision_id", row.indexed_revision_id)
      .eq("knowledge_source_id", sourceId)
      .eq("knowledge_space_id", space.id)
      .maybeSingle(),
    supabase
      .from("knowledge_publication_jobs")
      .select("status,failure_code,failure_summary")
      .eq("source_id", sourceId)
      .eq("knowledge_space_id", space.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (revisionError) throw new Error("Item pengetahuan tidak dapat dimuat.");

  const provenance = mapItemProvenance(row, basePath, webResult ? webResult : null);
  const indexedText = await loadIndexedArtifactText(supabase, indexedDoc);
  const preview = indexedText
    ? safePreview(indexedDoc?.artifact_media_type ?? null, indexedText)
    : provenance.excerpt !== null
      ? safePreview(provenance.mediaType, provenance.excerpt)
      : safePreview(null, row.content_text ?? "");
  const checksum =
    (revision?.content_checksum as string | null) ??
    (indexedDoc?.artifact_checksum as string | null) ??
    "";
  const activeRevisionId = row.active_revision_id ?? null;
  const publicationJobRecord =
    publicationJob && typeof publicationJob === "object"
      ? (publicationJob as Record<string, unknown>)
      : null;
  const publicationJobFailed = publicationJobRecord?.status === "failed";
  const failureCode =
    row.publication_failure_code ??
    (publicationJobFailed && typeof publicationJobRecord.failure_code === "string"
      ? publicationJobRecord.failure_code
      : null);
  const failureSummary =
    publicationJobRecord && typeof publicationJobRecord.failure_summary === "string"
      ? publicationJobRecord.failure_summary
      : "";

  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    publicationState: activeRevisionId ? "published" : "unpublished",
    pendingAction: publicationJobFailed ? null : (row.publication_action ?? null),
    indexedRevisionId: row.indexed_revision_id,
    activeRevisionId,
    updatedAt: row.updated_at,
    checksum,
    indexedAt: (revision?.created_at as string | null) ?? row.updated_at,
    sourceJob: provenance.sourceJob,
    sourceResultId: provenance.sourceResultId,
    canonicalUrl: provenance.canonicalUrl,
    finalUrl: provenance.finalUrl,
    preview,
    availableAction: activeRevisionId ? "unpublish" : "publish",
    publicationFailure: failureCode ? { code: failureCode, summary: failureSummary } : null,
  };
}

export function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
): Promise<KnowledgeIntakeListItem[]>;
export function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
  options: { page?: number; pageSize?: number },
): Promise<{ items: KnowledgeIntakeListItem[] } & PageMeta>;
export async function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
  options?: { page?: number; pageSize?: number },
): Promise<KnowledgeIntakeListItem[] | ({ items: KnowledgeIntakeListItem[] } & PageMeta)> {
  const numbered = options !== undefined;
  const params = new URLSearchParams();
  const page = parsePageParam(options?.page ?? 1);
  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  if (numbered) {
    params.set("mode", "numbered");
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
  }
  let apiBasePath: string;
  if (context.portal === "platform") {
    apiBasePath = "/api/platform/knowledge";
    params.set("owner", context.contextInstitutionId ?? "platform");
  } else {
    if (!context.contextInstitutionSlug) {
      throw new Error("Antrean intake tidak dapat dimuat.");
    }
    apiBasePath = `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
  }

  const result = await apiServerRequest<{
    items: Array<{
      id: string;
      title: string;
      kind: KnowledgeIntakeListItem["kind"];
      status: string;
      updated_at: string;
    }>;
    page?: number;
    pageSize?: number;
    totalItems?: number;
    totalPages?: number;
  }>(`${apiBasePath}/intake?${params.toString()}`);
  if (!result.ok || !result.data) {
    throw new Error("Antrean intake tidak dapat dimuat.");
  }

  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  const items = result.data.items.map((row) => {
    const status = row.status;
    const reviewHref = reviewableStatuses.has(status) ? `${basePath}/${row.id}/review` : null;
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      processingState: processingStateLabels[status] ?? status,
      reviewHref,
      updatedAt: row.updated_at,
    };
  });
  if (!numbered) return items;
  return {
    items,
    ...pageMeta(
      result.data.page ?? page,
      result.data.pageSize ?? pageSize,
      result.data.totalItems ?? items.length,
    ),
  };
}
