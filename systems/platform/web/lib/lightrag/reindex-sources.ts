import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { decryptAttachmentObject, type AttachmentAad } from "@/lib/gov-agent/attachments/crypto";
import { InputFailure } from "@/lib/knowledge/retry";
import { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import { knowledgeOwnerPrefix, loadKnowledgeSpaceById } from "@/lib/knowledge/context";

const BUCKET = "knowledge-files";

export type ReloadResult = {
  bytes: Uint8Array;
  mediaType: string;
  checksum: string;
};

export type SourceRow = {
  id: string;
  knowledge_space_id: string;
  kind: "file" | "text" | "url";
  storage_path: string | null;
  content_text: string | null;
  source_url: string | null;
  mime_type: string | null;
};

export async function reloadKnowledgeDocument(
  supabase: SupabaseClient<Database>,
  source: SourceRow,
  expectedChecksum: string,
): Promise<ReloadResult> {
  const space = await loadKnowledgeSpaceById(supabase, source.knowledge_space_id);
  if (!space) {
    throw new InputFailure(
      "SOURCE_SCOPE_MISMATCH",
      "Sumber pengetahuan bukan bagian dari ruang pemilik.",
    );
  }
  const ownerPrefix = knowledgeOwnerPrefix(space);
  if (source.kind === "file") {
    if (
      !source.storage_path ||
      !source.storage_path.startsWith(`${ownerPrefix}/${source.id}/`) ||
      !source.mime_type
    ) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Metadata file sumber tidak lengkap.");
    }
    const { data: blob, error } = await supabase.storage.from(BUCKET).download(source.storage_path);
    if (error)
      throw Object.assign(new Error("STORAGE_DOWNLOAD_FAILED"), { code: "STORAGE_DOWNLOAD" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== expectedChecksum) {
      throw new InputFailure("CONTENT_CHECKSUM_MISMATCH", "Checksum file sumber tidak sesuai.");
    }
    return { bytes, mediaType: source.mime_type, checksum };
  }
  if (source.kind === "text") {
    if (!source.content_text) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Teks sumber kosong.");
    }
    const bytes = new TextEncoder().encode(source.content_text);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== expectedChecksum) {
      throw new InputFailure("CONTENT_CHECKSUM_MISMATCH", "Checksum teks sumber tidak sesuai.");
    }
    return { bytes, mediaType: "text/plain", checksum };
  }
  const sourceKind: string = source.kind;
  if (sourceKind !== "url") {
    throw new InputFailure("UNSUPPORTED_SOURCE_KIND", "Jenis sumber tidak didukung.");
  }
  if (!source.source_url) {
    throw new InputFailure("URL_INVALID", "URL sumber tidak tersedia.");
  }
  const doc = await fetchPublicDocument(source.source_url);
  const bytes = doc.bytes;
  const checksum = createHash("sha256").update(bytes).digest("hex");
  return { bytes, mediaType: doc.contentType, checksum };
}

export async function reloadWebCandidate(
  supabase: SupabaseClient<Database>,
  scrapeRevisionId: string,
  spaceId: string,
): Promise<ReloadResult> {
  const { data: artifact, error } = await supabase
    .from("web_scrape_result_artifacts")
    .select("knowledge_space_id,storage_key,media_type,checksum")
    .eq("result_id", scrapeRevisionId)
    .eq("knowledge_space_id", spaceId)
    .eq("format", "markdown")
    .single();
  if (error || !artifact.storage_key) {
    throw Object.assign(new Error("WEB_SCRAPE_MARKDOWN_ARTIFACT_MISSING"), {
      code: "WEB_SCRAPE_MARKDOWN_ARTIFACT_MISSING",
    });
  }
  const { data: blob, error: storageError } = await supabase.storage
    .from("web-scrape-files")
    .download(artifact.storage_key);
  if (storageError) {
    throw Object.assign(new Error("WEB_SCRAPE_STORAGE_DOWNLOAD_FAILED"), {
      code: "STORAGE_DOWNLOAD",
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== artifact.checksum) {
    throw Object.assign(new Error("WEB_SCRAPE_ARTIFACT_CHECKSUM_MISMATCH"), {
      code: "ARTIFACT_CHECKSUM_MISMATCH",
    });
  }
  return { bytes, mediaType: artifact.media_type, checksum };
}

export async function reloadAttachment(
  supabase: SupabaseClient<Database>,
  attachmentId: string,
  workspaceSecret: string,
): Promise<ReloadResult> {
  const { data: attachment, error } = await supabase
    .from("agent_attachments")
    .select(
      "id,conversation_id,object_ref,object_iv,object_authentication_tag,checksum,detected_mime,declared_mime",
    )
    .eq("id", attachmentId)
    .single();
  if (error) {
    throw Object.assign(new Error("ATTACHMENT_NOT_FOUND"), { code: "ATTACHMENT_NOT_FOUND" });
  }

  const { data: blob, error: storageError } = await supabase.storage
    .from("attachments")
    .download(attachment.object_ref);
  if (storageError) {
    throw Object.assign(new Error("ATTACHMENT_STORAGE_DOWNLOAD_FAILED"), {
      code: "STORAGE_DOWNLOAD",
    });
  }

  const conversationId = attachment.conversation_id;
  const encryptedBytes = new Uint8Array(await blob.arrayBuffer());
  const iv = Buffer.from(attachment.object_iv, "base64");
  const authenticationTag = Buffer.from(attachment.object_authentication_tag, "base64");

  const encrypted = { ciphertext: encryptedBytes, iv, authenticationTag };
  const aad: AttachmentAad = { conversationId, attachmentId, purpose: "original" };

  const attachmentKey = createHash("sha256")
    .update(`attachment-key:${workspaceSecret}:${conversationId}:${attachmentId}`)
    .digest();

  const plaintext = decryptAttachmentObject(encrypted, attachmentKey, aad);
  const checksum = createHash("sha256").update(plaintext).digest("hex");
  if (checksum !== attachment.checksum) {
    throw new InputFailure("CONTENT_CHECKSUM_MISMATCH", "Checksum lampiran tidak sesuai.");
  }

  return {
    bytes: plaintext,
    mediaType: attachment.detected_mime ?? attachment.declared_mime,
    checksum,
  };
}
