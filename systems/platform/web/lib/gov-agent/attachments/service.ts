import "server-only";

import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { AttachmentRepository } from "./repository";
import { inspectAttachment, AttachmentInspectionError } from "./inspection";
import { encryptAttachmentObject } from "./crypto";
import type { AttachmentAad } from "./crypto";
import { MAX_ATTACHMENT_FILE_BYTES } from "./limits";

const STAGING_BUCKET = "attachments-staging";
const FINAL_BUCKET = "attachments";

export const NATIVE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export const PARSEABLE_DOCUMENT_MIMES = new Set([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

export type CreateUploadIntentInput = {
  conversationId: string;
  bindingHash: string;
  displayName: string;
  declaredMime: string;
  declaredBytes: number;
  idempotencyKey: string;
};

export type FinalizeUploadInput = {
  conversationId: string;
  attachmentId: string;
  bindingHash: string;
  idempotencyKey: string;
};

export type UploadIntentResult = {
  attachmentId: string;
  uploadUrl: string;
};

export interface AttachmentService {
  createUploadIntent(input: CreateUploadIntentInput): Promise<UploadIntentResult>;
  finalizeUpload(input: FinalizeUploadInput): Promise<void>;
  deleteAttachment(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void>;
  retryProcessing(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void>;
}

const RETRYABLE_CODES = new Set([
  "TRANSIENT_ERROR",
  "VIRUS_SCAN_FAILED",
  "PROCESSING_TIMEOUT",
]);

export type StorageOps = {
  createSignedUploadUrl(path: string): Promise<{ data: { signedUrl: string }; error: null } | { data: null; error: Error }>;
  download(path: string): Promise<{ data: Blob; error: null } | { data: null; error: Error }>;
  upload(path: string, data: BodyInit, options?: { contentType?: string; upsert?: boolean }): Promise<{ error: null } | { error: Error }>;
  remove(paths: string[]): Promise<{ error: null } | { error: Error }>;
};

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes) as BufferSource);
  return hexFromBuffer(hash);
}

function attachmentKey(): Uint8Array {
  const env = serverEnv();
  return new Uint8Array(Buffer.from(env.GOV_AGENT_ATTACHMENT_KEY, "base64"));
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as { code?: unknown }).code === "23505";
}

export class AttachmentServiceImpl implements AttachmentService {
  private storage: StorageOps;
  private encryptKey: Uint8Array;

  constructor(
    private repo: AttachmentRepository,
    storage?: StorageOps,
    encryptKey?: Uint8Array,
  ) {
    this.storage = storage ?? this.buildDefaultStorage();
    this.encryptKey = encryptKey ?? attachmentKey();
  }

  private buildDefaultStorage(): StorageOps {
    const env = serverEnv();
    const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    return {
      createSignedUploadUrl: (path) => client.storage.from(STAGING_BUCKET).createSignedUploadUrl(path) as ReturnType<StorageOps["createSignedUploadUrl"]>,
      download: (path) => client.storage.from(STAGING_BUCKET).download(path) as ReturnType<StorageOps["download"]>,
      upload: (path, data, opts) => client.storage.from(FINAL_BUCKET).upload(path, data, opts) as ReturnType<StorageOps["upload"]>,
      remove: (paths) => {
        const staging = paths.filter((p) => p.startsWith("staging/"));
        const rest = paths.filter((p) => !p.startsWith("staging/"));
        const ops: Array<ReturnType<StorageOps["remove"]>> = [];
        if (staging.length > 0) ops.push(client.storage.from(STAGING_BUCKET).remove(staging));
        if (rest.length > 0) ops.push(client.storage.from(FINAL_BUCKET).remove(rest));
        return Promise.all(ops).then(([r]) => r ?? { error: null });
      },
    };
  }

  async createUploadIntent(input: CreateUploadIntentInput): Promise<UploadIntentResult> {
    if (input.declaredBytes > MAX_ATTACHMENT_FILE_BYTES) {
      throw new AttachmentInspectionError("FILE_TOO_LARGE", "File exceeds 50 MiB limit");
    }

    const id = crypto.randomUUID();
    const stagingPath = `staging/${input.conversationId}/${id}`;

    const iv = randomBytes(12);
    const authTag = randomBytes(16);

    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    const checksum = await sha256(new TextEncoder().encode(input.idempotencyKey));

    await this.repo.createAttachment({
      id,
      conversationId: input.conversationId,
      displayName: input.displayName,
      declaredMime: input.declaredMime,
      byteSize: input.declaredBytes,
      checksum,
      objectRef: stagingPath,
      objectIv: Buffer.from(iv).toString("hex"),
      objectAuthenticationTag: Buffer.from(authTag).toString("hex"),
      expiresAt,
    });

    const signedUrlResult = await this.storage.createSignedUploadUrl(stagingPath);

    if (signedUrlResult.error) throw signedUrlResult.error;

    return {
      attachmentId: id,
      uploadUrl: signedUrlResult.data.signedUrl,
    };
  }

  async finalizeUpload(input: FinalizeUploadInput): Promise<void> {
    const attachment = await this.repo.loadOwnedAttachment({
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
      bindingHash: input.bindingHash,
    });

    if (!attachment) {
      throw new AttachmentInspectionError("NOT_FOUND", "Attachment not found");
    }

    if (attachment.state !== "uploading") {
      await this.repairDocumentContext(input, attachment);
      return;
    }

    const stagingPath = attachment.objectRef;

    if (!stagingPath) {
      throw new AttachmentInspectionError("NO_STAGING_PATH", "No staging path for attachment");
    }

    const { data: fileData, error: downloadError } = await this.storage.download(stagingPath);

    if (downloadError || !fileData) {
      throw new AttachmentInspectionError("DOWNLOAD_FAILED", "Failed to download uploaded file");
    }

    let bytes: Uint8Array | null = null;
    let enqueueError: AttachmentInspectionError | null = null;
    try {
      bytes = new Uint8Array(await fileData.arrayBuffer());

      const checksum = await sha256(bytes);

      const declaredMime = attachment.declaredMime ?? "application/octet-stream";
      const inspection = inspectAttachment(bytes, declaredMime);

      const aad: AttachmentAad = {
        conversationId: input.conversationId,
        attachmentId: input.attachmentId,
        purpose: "original",
      };

      const encrypted = encryptAttachmentObject(bytes, this.encryptKey, aad);

      const finalPath = `encrypted/${input.conversationId}/${input.attachmentId}`;

      const { error: uploadError } = await this.storage.upload(finalPath, Buffer.from(encrypted.ciphertext), {
        contentType: "application/octet-stream",
        upsert: false,
      });

      if (uploadError) {
        throw new AttachmentInspectionError("UPLOAD_FAILED", "Failed to upload encrypted file");
      }

      await this.repo.updateAttachment({
        attachmentId: input.attachmentId,
        objectRef: finalPath,
        objectIv: Buffer.from(encrypted.iv).toString("hex"),
        objectAuthenticationTag: Buffer.from(encrypted.authenticationTag).toString("hex"),
        checksum,
        detectedMime: inspection.detectedMime,
        byteSize: bytes.byteLength,
        state: "ready",
      });

      if (PARSEABLE_DOCUMENT_MIMES.has(inspection.detectedMime)) {
        await this.repo.upsertPendingArtifact({
          attachmentId: input.attachmentId,
          expiresAt: attachment.expiresAt,
        });
        enqueueError = await this.enqueueInitialParseJob(input, checksum);
      }

      try {
        const { error: cleanupError } = await this.storage.remove([stagingPath]);
        if (cleanupError) {
          console.warn("attachment staging cleanup failed", {
            code: "STAGING_CLEANUP_FAILED",
            attachmentId: input.attachmentId,
          });
        }
      } catch {
        console.warn("attachment staging cleanup failed", {
          code: "STAGING_CLEANUP_FAILED",
          attachmentId: input.attachmentId,
        });
      }

      await this.repo.touchSession({
        conversationId: input.conversationId,
        bindingHash: input.bindingHash,
      });

      if (enqueueError) throw enqueueError;
    } finally {
      bytes?.fill(0);
    }
  }

  async deleteAttachment(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void> {
    const attachment = await this.repo.loadOwnedAttachment({
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
      bindingHash: input.bindingHash,
    });

    if (!attachment) {
      throw new AttachmentInspectionError("NOT_FOUND", "Attachment not found");
    }

    if (await this.repo.hasUndeliveredLockedReview({
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
    })) {
      throw new AttachmentInspectionError(
        "ATTACHMENT_REVIEW_LOCKED",
        "Attachment is locked by an undelivered review",
      );
    }

    const artifact = await this.repo.loadArtifact(input.attachmentId);
    const refs = [attachment.objectRef, artifact?.encryptedArtifactRef]
      .filter((ref): ref is string => Boolean(ref));
    if (refs.length > 0) {
      await this.storage.remove(Array.from(new Set(refs)));
    }

    await this.repo.deleteAttachment({
      attachmentId: input.attachmentId,
      bindingHash: input.bindingHash,
    });

    await this.repo.touchSession({
      conversationId: input.conversationId,
      bindingHash: input.bindingHash,
    });
  }

  async retryProcessing(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void> {
    const attachment = await this.repo.loadOwnedAttachment({
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
      bindingHash: input.bindingHash,
    });

    if (!attachment) {
      throw new AttachmentInspectionError("NOT_FOUND", "Attachment not found");
    }

    const artifact = await this.repo.loadArtifact(input.attachmentId);
    if (artifact) {
      const code = artifact.safeFailureCode ?? "";
      if (
        attachment.state !== "ready"
        || artifact.processingState !== "failed"
        || !RETRYABLE_CODES.has(code)
      ) {
        throw new AttachmentInspectionError("NOT_RETRYABLE", "Attachment is not in a retryable context state");
      }
      await this.repo.upsertPendingArtifact({
        attachmentId: input.attachmentId,
        expiresAt: attachment.expiresAt,
      });
      await this.repo.enqueueJob({
        attachmentId: input.attachmentId,
        jobKind: "parse_document",
        idempotencyKey: `parse-retry-${input.attachmentId}-${crypto.randomUUID()}`,
      });
    } else {
      if (attachment.state !== "failed") {
        throw new AttachmentInspectionError("NOT_RETRYABLE", "Attachment is not in failed state");
      }

      const code = attachment.safeFailureCode ?? "";
      if (!RETRYABLE_CODES.has(code)) {
        throw new AttachmentInspectionError("NOT_RETRYABLE", "Failure code is not retryable");
      }

      await this.repo.updateAttachmentState({
        attachmentId: input.attachmentId,
        state: "processing",
      });

      await this.repo.enqueueJob({
        attachmentId: input.attachmentId,
        jobKind: "virus_scan",
        idempotencyKey: `retry-${input.attachmentId}`,
      });
    }

    await this.repo.touchSession({
      conversationId: input.conversationId,
      bindingHash: input.bindingHash,
    });
  }

  private async repairDocumentContext(
    input: FinalizeUploadInput,
    attachment: Awaited<ReturnType<AttachmentRepository["loadOwnedAttachment"]>>,
  ): Promise<void> {
    if (
      attachment?.state !== "ready"
      || !attachment.checksum
      || !PARSEABLE_DOCUMENT_MIMES.has(attachment.detectedMime ?? attachment.declaredMime)
    ) {
      return;
    }

    const artifact = await this.repo.loadArtifact(input.attachmentId);
    if (artifact?.processingState === "ready" || artifact?.processingState === "processing" || artifact?.processingState === "failed") {
      return;
    }

    if (!artifact) {
      await this.repo.upsertPendingArtifact({
        attachmentId: input.attachmentId,
        expiresAt: attachment.expiresAt,
      });
    }

    const enqueueError = await this.enqueueInitialParseJob(input, attachment.checksum);
    if (enqueueError) throw enqueueError;
  }

  private async enqueueInitialParseJob(
    input: FinalizeUploadInput,
    checksum: string,
  ): Promise<AttachmentInspectionError | null> {
    try {
      await this.repo.enqueueJob({
        attachmentId: input.attachmentId,
        jobKind: "parse_document",
        idempotencyKey: `parse-${input.attachmentId}-${checksum}`,
      });
      return null;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      const enqueueError = new AttachmentInspectionError(
        "TRANSIENT_ERROR",
        "Document processing could not be queued",
      );
      await this.repo.failArtifact({
        attachmentId: input.attachmentId,
        safeFailureCode: enqueueError.code,
      });
      return enqueueError;
    }
  }
}
