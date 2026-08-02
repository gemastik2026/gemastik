import "server-only";

import { createHash } from "node:crypto";
import sanitizeHtml from "sanitize-html";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { assertKnowledgeAdminAccess } from "./access";
import { normalizeKnowledgeMimeType, OFFICE_MEDIA_TYPES, sourceIdSchema, sourceTitle, sanitizePastedText, textSourceSchema, urlSourceSchema, validateKnowledgeFile, knowledgeEditSchema } from "./schema";
import { createKnowledgeSnapshot } from "./snapshots";
import { uploadThenTransactKnowledgeSnapshot } from "./editing";
import { createFileDraft } from "./batches";
import { extractKnowledge, extractedKnowledgeToMarkdown } from "./extract";
import { fetchPublicDocument } from "./url-policy";
import type { AdapterMediaType } from "@/lib/lightrag/contracts";
import type { KnowledgeSourceListItem } from "./types";

const bucket = "knowledge-files";
const uuid = sourceIdSchema;

type AdminClient = ReturnType<typeof createAdminSupabase>;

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

function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function removeObject(supabase: AdminClient, path: string) {
  const { error } = await supabase.storage.from(bucket).remove([path]);
  if (error) throw new Error(error.message);
}

export async function createFileSource(input: { actorId: string; institutionId: string; title: string; file: File }): Promise<{ sourceId: string; jobId: string }> {
  const title = sourceTitle.parse(input.title);
  const { supabase } = await assertKnowledgeAdminAccess({ actorId: input.actorId, institutionId: input.institutionId });
  const inspected = await inspectFile(input.file);
  const sourceId = crypto.randomUUID();
  const storagePath = `${input.institutionId}/${sourceId}/${inspected.pathName}`;
  const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, inspected.bytes, { contentType: inspected.mimeType, upsert: false });
  if (uploadError) throw new Error(`File tidak dapat diunggah: ${uploadError.message}`);
  try {
    const draft = await createFileDraft({
      actorId: input.actorId,
      institutionId: input.institutionId,
      title,
      mimeType: inspected.mimeType,
      byteSize: input.file.size,
      contentChecksum: checksumOf(inspected.bytes),
      storagePath,
    });
    return { sourceId: draft.sourceId, jobId: draft.jobId };
  } catch (error) {
    await removeObject(supabase, storagePath).catch(() => undefined);
    throw error;
  }
}

type SnapshotRow = { source_id: string; revision_id: string; job_id: string };

export type TextSourcePorts = {
  assertAccess(input: { actorId: string; institutionId: string }): Promise<void>;
  upload(input: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: "text/markdown";
    upsert: false;
  }): Promise<void>;
  create(input: {
    actorId: string;
    institutionId: string;
    sourceId: string;
    revisionId: string;
    title: string;
    originalText: string;
    bucket: string;
    path: string;
    checksum: string;
  }): Promise<SnapshotRow>;
  remove(input: { bucket: string; path: string }): Promise<void>;
  logCleanupFailure(input: {
    code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED";
    institutionId: string;
    sourceId: string;
    revisionId: string;
  }): Promise<void>;
};

export type UrlSourcePorts = TextSourcePorts & {
  fetch(url: string): Promise<{ finalUrl: string; contentType: "text/html" | "text/plain"; bytes: Uint8Array }>;
  extract(input: { kind: "url"; title: string; mimeType: string; bytes: Uint8Array; finalUrl: string }): Promise<{ title: string; sections: Array<{ text: string; heading?: string; reference?: string }> }>;
};

function productionTextSourcePorts(): TextSourcePorts {
  return {
    async assertAccess({ actorId, institutionId }) {
      await assertKnowledgeAdminAccess({ actorId, institutionId });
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
    async create(input) {
      const supabase = createAdminSupabase();
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        name: string,
        args: Record<string, string | number>,
      ) => Promise<{ data: SnapshotRow[] | null; error: { code?: string; message: string } | null }>;
      const { data, error } = await rpc("create_knowledge_text_source_with_snapshot", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        p_source_id: input.sourceId,
        p_revision_id: input.revisionId,
        title_snapshot: input.title,
        original_text: input.originalText,
        content_storage_bucket: input.bucket,
        content_storage_path: input.path,
        content_checksum: input.checksum,
      });
      if (error) throw Object.assign(new Error(error.message), { code: error.code ?? "RPC_FAILED" });
      const row = data?.[0];
      if (!row) throw new Error("CREATE_SNAPSHOT_NO_RESULT");
      return row;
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
        input.institutionId,
        input.sourceId,
        input.revisionId,
      );
    },
  };
}

function productionUrlSourcePorts(): UrlSourcePorts {
  const textPorts = productionTextSourcePorts();
  return {
    ...textPorts,
    async create(input) {
      const supabase = createAdminSupabase();
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        name: string,
        args: Record<string, string | number>,
      ) => Promise<{ data: SnapshotRow[] | null; error: { code?: string; message: string } | null }>;
      const { data, error } = await rpc("create_knowledge_url_source_with_snapshot", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        p_source_id: input.sourceId,
        p_revision_id: input.revisionId,
        title_snapshot: input.title,
        source_url: input.originalText,
        content_storage_bucket: input.bucket,
        content_storage_path: input.path,
        content_checksum: input.checksum,
      });
      if (error) throw Object.assign(new Error(error.message), { code: error.code ?? "RPC_FAILED" });
      const row = data?.[0];
      if (!row) throw new Error("CREATE_SNAPSHOT_NO_RESULT");
      return row;
    },
    async fetch(url) {
      const remote = await fetchPublicDocument(url);
      return { finalUrl: remote.finalUrl, contentType: remote.contentType, bytes: remote.bytes };
    },
    async extract(input) {
      return extractKnowledge({
        kind: "url",
        title: input.title,
        mimeType: input.mimeType,
        bytes: input.bytes,
        finalUrl: input.finalUrl,
      });
    },
  };
}

export async function createTextSource(
  input: { actorId: string; institutionId: string; title: string; text: string },
  ports: TextSourcePorts = productionTextSourcePorts(),
): Promise<{ sourceId: string; revisionId: string; jobId: string }> {
  const parsed = textSourceSchema.parse({ title: input.title, text: input.text });
  const sanitized = sanitizePastedText(parsed.text);
  const markdown = knowledgeEditSchema.parse({ title: parsed.title, markdown: sanitized }).markdown;
  await ports.assertAccess({ actorId: input.actorId, institutionId: input.institutionId });

  const sourceId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const snapshot = createKnowledgeSnapshot({
    institutionId: input.institutionId,
    sourceId,
    revisionId,
    markdown,
  });

  return uploadThenTransactKnowledgeSnapshot({
    institutionId: input.institutionId,
    sourceId,
    snapshot,
    async transact(current) {
      const created = await ports.create({
        actorId: input.actorId,
        institutionId: input.institutionId,
        sourceId,
        revisionId: current.revisionId,
        title: parsed.title,
        originalText: sanitized,
        bucket: current.bucket,
        path: current.path,
        checksum: current.checksum,
      });
      return { sourceId: created.source_id, revisionId: created.revision_id, jobId: created.job_id };
    },
  }, ports);
}

export async function createUrlSource(
  input: { actorId: string; institutionId: string; title: string; url: string },
  ports: UrlSourcePorts = productionUrlSourcePorts(),
): Promise<{ sourceId: string; revisionId: string; jobId: string }> {
  const parsed = urlSourceSchema.parse({ title: input.title, url: input.url });
  const submittedUrl = new URL(parsed.url).toString();
  await ports.assertAccess({ actorId: input.actorId, institutionId: input.institutionId });

  const remote = await ports.fetch(submittedUrl);
  const extracted = await ports.extract({
    kind: "url",
    title: parsed.title,
    mimeType: remote.contentType,
    bytes: remote.bytes,
    finalUrl: remote.finalUrl,
  });
  const markdown = knowledgeEditSchema.parse({
    title: parsed.title,
    markdown: extractedKnowledgeToMarkdown(extracted),
  }).markdown;

  const sourceId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const snapshot = createKnowledgeSnapshot({
    institutionId: input.institutionId,
    sourceId,
    revisionId,
    markdown,
  });

  return uploadThenTransactKnowledgeSnapshot({
    institutionId: input.institutionId,
    sourceId,
    snapshot,
    async transact(current) {
      const created = await ports.create({
        actorId: input.actorId,
        institutionId: input.institutionId,
        sourceId,
        revisionId: current.revisionId,
        title: parsed.title,
        originalText: submittedUrl,
        bucket: current.bucket,
        path: current.path,
        checksum: current.checksum,
      });
      return { sourceId: created.source_id, revisionId: created.revision_id, jobId: created.job_id };
    },
  }, ports);
}

export async function deleteSource(input: { actorId: string; institutionId: string; sourceId: string }): Promise<void> {
  const { supabase } = await assertKnowledgeAdminAccess({
    actorId: input.actorId,
    institutionId: input.institutionId,
    sourceId: input.sourceId,
    requireActiveSource: true,
  });
  const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, string>) => Promise<{ error: { message: string } | null }>;
  const { error } = await rpc("deactivate_knowledge_source", { actor_id: input.actorId, target_institution_id: input.institutionId, source_id: input.sourceId });
  if (error) throw new Error("Sumber tidak dapat dinonaktifkan.");
}

export async function getSourceFileUrl(input: { actorId: string; institutionId: string; sourceId: string }): Promise<{ signedUrl: string; expiresIn: 60 }> {
  const { supabase } = await assertKnowledgeAdminAccess({
    actorId: input.actorId,
    institutionId: input.institutionId,
    sourceId: input.sourceId,
    requireActiveSource: true,
  });
  const { data: source, error } = await supabase.from("knowledge_sources").select("storage_path,kind").eq("id", input.sourceId).eq("institution_id", input.institutionId).eq("is_active", true).maybeSingle();
  if (error || !source || source.kind !== "file" || !source.storage_path) throw new Error("File sumber tidak ditemukan.");
  const { data, error: signError } = await supabase.storage.from(bucket).createSignedUrl(source.storage_path, 60);
  if (signError || !data?.signedUrl) throw new Error("URL file tidak dapat dibuat.");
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
