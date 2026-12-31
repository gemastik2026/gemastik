import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { StorageService } from "../storage/storage.service";
import { decryptAttachmentObject, encryptAttachmentObject, type AttachmentAad } from "./crypto";
import {
  AttachmentInspectionError,
  inspectAttachment,
  MAX_ATTACHMENT_FILE_BYTES,
} from "./inspection";

export const NATIVE_IMAGE_MIMES = new Set(["image/png", "image/jpeg"]);

export const DIRECT_TEXT_MIMES = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/csv",
  "text/html",
]);

export const PARSEABLE_DOCUMENT_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

type AttachmentRow = {
  id: string;
  conversation_id: string;
  display_name: string;
  declared_mime: string;
  detected_mime: string | null;
  byte_size: string | number;
  checksum: string;
  state: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  expires_at: Date;
  safe_failure_code: string | null;
  created_at: Date;
  updated_at: Date;
  upload_purpose: "chat" | "form_requirement";
  form_field_key: string | null;
  upload_intent_request_hash: string | null;
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

@Injectable()
export class AttachmentsService {
  private readonly config: AppConfig;
  private readonly key: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.key = Buffer.from(this.config.GOV_AGENT_ATTACHMENT_KEY, "base64");
    if (this.key.byteLength !== 32) {
      throw new Error("GOV_AGENT_ATTACHMENT_KEY must decode to 32 bytes");
    }
  }

  private async assertConversation(conversationId: string, bindingHash: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.agent_conversations
        where id = $1 and binding_hash = $2 limit 1`,
      [conversationId, bindingHash],
    );
    if (!rows[0]) throw new AppError(404, "CONVERSATION_NOT_FOUND");
  }

  private async loadOwned(
    conversationId: string,
    attachmentId: string,
    bindingHash: string,
  ): Promise<AttachmentRow | null> {
    await this.assertConversation(conversationId, bindingHash);
    const rows = await this.dataSource.query<AttachmentRow[]>(
      `select * from public.agent_attachments
        where id = $1 and conversation_id = $2 limit 1`,
      [attachmentId, conversationId],
    );
    return rows[0] ?? null;
  }

  async createUploadIntent(input: {
    conversationId: string;
    bindingHash: string;
    displayName: string;
    declaredMime: string;
    declaredBytes: number;
    idempotencyKey: string;
    purpose?: "chat" | "form_requirement" | undefined;
    formFieldKey?: string | null | undefined;
  }): Promise<{ attachmentId: string; uploadUrl: string; expiresAt: string }> {
    if (input.declaredBytes > MAX_ATTACHMENT_FILE_BYTES) {
      throw new AppError(413, "FILE_TOO_LARGE");
    }
    const purpose = input.purpose ?? "chat";
    const formFieldKey = purpose === "form_requirement" ? (input.formFieldKey ?? null) : null;
    if (
      purpose === "form_requirement" &&
      (!formFieldKey || !/^[a-z][a-z0-9_]{0,79}$/.test(formFieldKey))
    ) {
      throw new AppError(400, "INVALID_REQUEST");
    }
    await this.assertConversation(input.conversationId, input.bindingHash);

    const requestHash = sha256(
      JSON.stringify({
        displayName: input.displayName,
        declaredMime: input.declaredMime,
        declaredBytes: input.declaredBytes,
        purpose,
        formFieldKey,
      }),
    );
    const existing = await this.dataSource.query<AttachmentRow[]>(
      `select * from public.agent_attachments
        where conversation_id = $1 and upload_intent_key = $2
        limit 1`,
      [input.conversationId, input.idempotencyKey],
    );
    if (existing[0]) {
      if (
        existing[0].state !== "uploading" ||
        existing[0].upload_intent_request_hash !== requestHash
      ) {
        throw new AppError(409, "UPLOAD_INTENT_CONFLICT");
      }
      return {
        attachmentId: existing[0].id,
        uploadUrl: `/api/gov-agent/conversations/${input.conversationId}/attachments/${existing[0].id}/content`,
        expiresAt: existing[0].expires_at.toISOString(),
      };
    }

    const id = randomUUID();
    const stagingKey = `staging/${input.conversationId}/${id}`;
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    const placeholderIv = Buffer.alloc(12).toString("hex");
    const placeholderTag = Buffer.alloc(16).toString("hex");

    await this.dataSource.query(
      `insert into public.agent_attachments
         (id, conversation_id, display_name, declared_mime, byte_size, checksum,
          state, object_ref, object_iv, object_authentication_tag, expires_at,
          upload_intent_key, upload_intent_request_hash, upload_purpose, form_field_key)
       values ($1, $2, $3, $4, $5, $6, 'uploading', $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        input.conversationId,
        input.displayName,
        input.declaredMime,
        input.declaredBytes,
        sha256(input.idempotencyKey),
        stagingKey,
        placeholderIv,
        placeholderTag,
        expiresAt,
        input.idempotencyKey,
        requestHash,
        purpose,
        formFieldKey,
      ],
    );

    return {
      attachmentId: id,
      uploadUrl: `/api/gov-agent/conversations/${input.conversationId}/attachments/${id}/content`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async uploadContent(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
    body: Uint8Array | Buffer;
    contentType?: string | undefined;
  }): Promise<{ byteLength: number }> {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    if (attachment.state !== "uploading") {
      throw new AppError(409, "UPLOAD_STATE_CONFLICT");
    }
    if (new Date(attachment.expires_at).getTime() <= Date.now()) {
      throw new AppError(410, "UPLOAD_EXPIRED");
    }
    if (attachment.object_ref !== `staging/${input.conversationId}/${attachment.id}`) {
      throw new AppError(409, "UPLOAD_STATE_CONFLICT");
    }
    const bytes = Buffer.isBuffer(input.body)
      ? input.body
      : Buffer.from(input.body.buffer, input.body.byteOffset, input.body.byteLength);
    if (bytes.byteLength > MAX_ATTACHMENT_FILE_BYTES) {
      throw new AppError(413, "FILE_TOO_LARGE");
    }
    if (bytes.byteLength !== Number(attachment.byte_size)) {
      throw new AppError(422, "BYTE_SIZE_MISMATCH");
    }
    const normalizedContentType = input.contentType?.split(";")[0]?.trim().toLowerCase();
    if (
      normalizedContentType &&
      normalizedContentType !== "application/octet-stream" &&
      normalizedContentType !== attachment.declared_mime.toLowerCase()
    ) {
      throw new AppError(415, "CONTENT_TYPE_MISMATCH");
    }
    await this.storage.putObject({
      bucket: this.storage.buckets.staging,
      key: attachment.object_ref,
      body: bytes,
      contentType: attachment.declared_mime,
    });
    return { byteLength: bytes.byteLength };
  }

  async downloadContent(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<{ bytes: Buffer; contentType: string; displayName: string }> {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    if (attachment.state !== "ready" && attachment.state !== "attached_to_form") {
      throw new AppError(409, "ATTACHMENT_NOT_READY");
    }
    if (!attachment.object_ref.startsWith("encrypted/")) {
      throw new AppError(404, "NOT_FOUND");
    }
    const encryptedBytes = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      attachment.object_ref,
    );
    const decrypted = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(encryptedBytes),
        iv: Buffer.from(attachment.object_iv, "hex"),
        authenticationTag: Buffer.from(attachment.object_authentication_tag, "hex"),
      },
      this.key,
      {
        conversationId: input.conversationId,
        attachmentId: input.attachmentId,
        purpose: "original",
      },
    );
    return {
      bytes: Buffer.from(decrypted),
      contentType: attachment.detected_mime ?? attachment.declared_mime,
      displayName: attachment.display_name,
    };
  }

  async finalizeUpload(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
    idempotencyKey: string;
  }): Promise<void> {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    if (attachment.state !== "uploading") return;
    if (new Date(attachment.expires_at).getTime() <= Date.now()) {
      throw new AppError(410, "UPLOAD_EXPIRED");
    }

    const stagingKey = attachment.object_ref;
    let bytes: Buffer;
    try {
      bytes = await this.storage.getObjectBytes(this.storage.buckets.staging, stagingKey);
    } catch {
      throw new AppError(422, "DOWNLOAD_FAILED");
    }
    if (bytes.byteLength > MAX_ATTACHMENT_FILE_BYTES) {
      throw new AppError(413, "FILE_TOO_LARGE");
    }

    let inspection: ReturnType<typeof inspectAttachment>;
    try {
      inspection = inspectAttachment(bytes, attachment.declared_mime);
    } catch (error) {
      if (error instanceof AttachmentInspectionError) {
        await this.dataSource.query(
          `update public.agent_attachments
              set state = 'failed', safe_failure_code = $2, updated_at = now()
            where id = $1`,
          [attachment.id, error.code],
        );
        throw new AppError(422, error.code);
      }
      throw error;
    }

    const aad: AttachmentAad = {
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
      purpose: "original",
    };
    const encrypted = encryptAttachmentObject(bytes, this.key, aad);
    const finalKey = `encrypted/${input.conversationId}/${input.attachmentId}`;

    await this.storage.putObject({
      bucket: this.storage.buckets.attachments,
      key: finalKey,
      body: Buffer.from(encrypted.ciphertext),
      contentType: "application/octet-stream",
    });

    await this.dataSource.query(
      `update public.agent_attachments
          set object_ref = $2,
              object_iv = $3,
              object_authentication_tag = $4,
              checksum = $5,
              detected_mime = $6,
              byte_size = $7,
              state = 'ready',
              safe_failure_code = null,
              updated_at = now()
        where id = $1`,
      [
        attachment.id,
        finalKey,
        Buffer.from(encrypted.iv).toString("hex"),
        Buffer.from(encrypted.authenticationTag).toString("hex"),
        sha256(bytes),
        inspection.detectedMime,
        bytes.byteLength,
      ],
    );

    if (
      PARSEABLE_DOCUMENT_MIMES.has(inspection.detectedMime) &&
      attachment.upload_purpose === "chat"
    ) {
      await this.dataSource.query(
        `insert into public.agent_attachment_artifacts
           (attachment_id, processing_state, expires_at, location_summary)
         values ($1, 'pending', $2, '')
         on conflict (attachment_id) do nothing`,
        [attachment.id, attachment.expires_at],
      );
      await this.dataSource.query(
        `insert into public.agent_attachment_jobs
           (attachment_id, job_kind, idempotency_key)
         values ($1, 'parse_document', $2)
         on conflict (idempotency_key) do nothing`,
        [attachment.id, `parse-${attachment.id}-${sha256(bytes)}`],
      );
    }

    await this.storage
      .deleteObject(this.storage.buckets.staging, stagingKey)
      .catch(() => undefined);
    await this.dataSource.query(`select public.touch_agent_session($1, $2)`, [
      input.conversationId,
      input.bindingHash,
    ]);
  }

  async status(input: { conversationId: string; attachmentId: string; bindingHash: string }) {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    const mime = attachment.detected_mime ?? attachment.declared_mime;
    if (attachment.upload_purpose === "form_requirement") {
      return {
        transportState:
          attachment.state === "ready" || attachment.state === "attached_to_form"
            ? "ready"
            : attachment.state,
        contextState: "unavailable" as const,
        failureCode:
          attachment.state === "ready" || attachment.state === "attached_to_form"
            ? null
            : attachment.safe_failure_code,
        purpose: attachment.upload_purpose,
        fieldKey: attachment.form_field_key,
      };
    }
    const transportState =
      attachment.state === "ready" || attachment.state === "attached_to_form"
        ? "ready"
        : attachment.state;
    let contextState: "pending" | "ready" | "failed" | "unavailable";
    let failureCode: string | null =
      transportState === "ready" ? null : attachment.safe_failure_code;

    if (NATIVE_IMAGE_MIMES.has(mime) || DIRECT_TEXT_MIMES.has(mime)) {
      contextState = "ready";
    } else if (PARSEABLE_DOCUMENT_MIMES.has(mime)) {
      const artifact = await this.dataSource.query<
        Array<{ processing_state: string; safe_failure_code: string | null }>
      >(
        `select processing_state, safe_failure_code
           from public.agent_attachment_artifacts where attachment_id = $1`,
        [attachment.id],
      );
      contextState =
        artifact[0]?.processing_state === "ready"
          ? "ready"
          : artifact[0]?.processing_state === "failed"
            ? "failed"
            : "pending";
      if (contextState === "failed") {
        failureCode = artifact[0]?.safe_failure_code ?? null;
      }
    } else {
      contextState = "unavailable";
    }
    return { transportState, contextState, failureCode };
  }

  async deleteAttachment(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void> {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    const bucket = attachment.object_ref.startsWith("staging/")
      ? this.storage.buckets.staging
      : this.storage.buckets.attachments;
    await this.storage.deleteObject(bucket, attachment.object_ref).catch(() => undefined);
    await this.dataSource.query(`delete from public.agent_attachments where id = $1`, [
      attachment.id,
    ]);
  }

  async retryProcessing(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<void> {
    const attachment = await this.loadOwned(
      input.conversationId,
      input.attachmentId,
      input.bindingHash,
    );
    if (!attachment) throw new AppError(404, "NOT_FOUND");
    const mime = attachment.detected_mime ?? attachment.declared_mime;

    if (attachment.state === "ready" && PARSEABLE_DOCUMENT_MIMES.has(mime)) {
      const artifact = await this.dataSource.query<Array<{ processing_state: string }>>(
        `select processing_state from public.agent_attachment_artifacts
          where attachment_id = $1 limit 1`,
        [attachment.id],
      );
      if (artifact[0]?.processing_state !== "failed") {
        throw new AppError(409, "NOT_RETRYABLE");
      }
      await this.dataSource.query(
        `update public.agent_attachment_artifacts
            set processing_state = 'pending', safe_failure_code = null
          where attachment_id = $1`,
        [attachment.id],
      );
      await this.dataSource.query(
        `insert into public.agent_attachment_jobs
           (attachment_id, job_kind, idempotency_key)
         values ($1, 'parse_document', $2)
         on conflict (idempotency_key) do nothing`,
        [attachment.id, `parse-retry-${attachment.id}-${randomUUID()}`],
      );
      return;
    }

    const retryable = new Set(["TRANSIENT_ERROR", "VIRUS_SCAN_FAILED", "PROCESSING_TIMEOUT"]);
    if (!retryable.has(attachment.safe_failure_code ?? "")) {
      throw new AppError(409, "NOT_RETRYABLE");
    }
    await this.dataSource.query(
      `update public.agent_attachments
          set state = 'processing', safe_failure_code = null, updated_at = now()
        where id = $1`,
      [attachment.id],
    );
    await this.dataSource.query(
      `insert into public.agent_attachment_jobs
         (attachment_id, job_kind, idempotency_key)
       values ($1, 'virus_scan', $2)
       on conflict (idempotency_key) do nothing`,
      [attachment.id, `retry-${attachment.id}-${randomUUID()}`],
    );
  }
}
