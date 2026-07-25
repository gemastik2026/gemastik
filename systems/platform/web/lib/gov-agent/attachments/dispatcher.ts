import "server-only";

import { Buffer } from "node:buffer";
import type { TransferMode, DispatchResult, DocumentEnvelope } from "@/lib/mcp/types";
import type { AttachmentRepository, AttachmentRecord } from "./repository";
import type { EncryptedAttachmentObject, AttachmentAad } from "./crypto";
import type { McpConnectionSecret, McpCallResult } from "@/lib/mcp/types";

const CHECKSUM_RE = /^[a-f0-9]{64}$/;

export type DispatchInput = {
  conversationId: string;
  bindingHash: string;
  attachmentId: string;
  fieldKey: string;
  operation: string;
  reviewVersion: number;
  publishedVersionId: string;
  idempotencyKey: string;
  toolName: string;
  toolConnection: McpConnectionSecret;
  transferMode: TransferMode;
};

export interface Dispatcher {
  dispatch(input: DispatchInput): Promise<DispatchResult>;
}

export type CryptoOps = {
  decryptAttachment(encrypted: EncryptedAttachmentObject, key: Uint8Array, aad: AttachmentAad): Uint8Array;
};

export class DispatcherImpl implements Dispatcher {
  constructor(
    private repo: AttachmentRepository,
    private crypto: CryptoOps,
    private callTool: (connection: McpConnectionSecret, name: string, input: unknown, mutation: boolean, idempotencyKey?: string) => Promise<McpCallResult>,
    private attachmentKey?: Uint8Array,
  ) {}

  async dispatch(input: DispatchInput): Promise<DispatchResult> {
    const existing = await this.repo.loadDelivery(input.attachmentId, input.idempotencyKey);
    if (existing) {
      if (existing.publishedVersionId === input.publishedVersionId && existing.operation === input.operation) {
        return { status: "success", mode: existing.mode as TransferMode, deliveryId: existing.id };
      }
      return { status: "failed", code: "IDEMPOTENCY_SNAPSHOT_CHANGED" };
    }

    const attachment = await this.repo.loadOwnedAttachment({
      conversationId: input.conversationId,
      attachmentId: input.attachmentId,
      bindingHash: input.bindingHash,
    });

    if (!attachment) {
      return { status: "failed", code: "NOT_OWNED" };
    }

    if (attachment.state !== "attached_to_form") {
      return { status: "failed", code: "NOT_CONSENTED" };
    }

    const links = await this.repo.loadAttachmentLinks({
      conversationId: input.conversationId,
    });

    const link = links.find((l) => l.attachmentId === input.attachmentId);
    if (!link || link.reviewVersion !== input.reviewVersion) {
      return { status: "failed", code: "REVIEW_VERSION_MISMATCH" };
    }

    if (attachment.checksum && !CHECKSUM_RE.test(attachment.checksum)) {
      return { status: "failed", code: "CHECKSUM_MISMATCH" };
    }

    switch (input.transferMode) {
      case "direct":
        return this.dispatchDirect(input, attachment);
      case "upload_intent":
        return this.dispatchUploadIntent(input);
      case "opaque_reference":
        return this.dispatchOpaqueReference(input);
      default:
        return { status: "failed", code: "UNKNOWN_MODE" };
    }
  }

  private async dispatchDirect(
    input: DispatchInput,
    attachment: AttachmentRecord,
  ): Promise<DispatchResult> {
    let plaintext: Uint8Array | null = null;
    try {
      const objectRef = attachment.objectRef;
      if (!objectRef) return { status: "failed", code: "NO_OBJECT_REF" };

      const aad: AttachmentAad = {
        conversationId: input.conversationId,
        attachmentId: input.attachmentId,
        purpose: "original",
      };

      const encrypted: EncryptedAttachmentObject = {
        ciphertext: new Uint8Array(),
        iv: new Uint8Array(),
        authenticationTag: new Uint8Array(),
      };

      plaintext = this.crypto.decryptAttachment(encrypted, this.attachmentKey ?? new Uint8Array(32), aad);

      const envelope: DocumentEnvelope = {
        fieldKey: input.fieldKey,
        filename: attachment.displayName ?? input.attachmentId,
        mimeType: attachment.declaredMime ?? "application/octet-stream",
        byteSize: attachment.byteSize ?? plaintext.byteLength,
        checksum: attachment.checksum ?? "",
        contentBase64: Buffer.from(plaintext).toString("base64"),
      };

      const toolResult = await this.callTool(
        input.toolConnection,
        input.toolName,
        envelope,
        true,
        input.idempotencyKey,
      );

      if (toolResult.status !== "success") {
        return { status: "failed", code: "TOOL_CALL_FAILED", message: toolResult.error };
      }

      const deliveryId = await this.repo.saveDelivery({
        attachmentId: input.attachmentId,
        operation: input.operation,
        publishedVersionId: input.publishedVersionId,
        idempotencyKey: input.idempotencyKey,
        mode: "direct",
        outcome: "success",
      });

      return { status: "success", mode: "direct", deliveryId, toolResult: toolResult.result };
    } finally {
      if (plaintext) {
        plaintext.fill(0);
      }
    }
  }

  private async dispatchUploadIntent(input: DispatchInput): Promise<DispatchResult> {
    const intentResult = await this.callTool(
      input.toolConnection,
      input.toolName,
      { fieldKey: input.fieldKey, operation: input.operation, attachmentId: input.attachmentId },
      true,
      `intent-${input.idempotencyKey}`,
    );

    if (intentResult.status !== "success") {
      return { status: "failed", code: "INTENT_FAILED", message: intentResult.error };
    }

    const deliveryId = await this.repo.saveDelivery({
      attachmentId: input.attachmentId,
      operation: input.operation,
      publishedVersionId: input.publishedVersionId,
      idempotencyKey: input.idempotencyKey,
      mode: "upload_intent",
      outcome: "success",
    });

    return { status: "success", mode: "upload_intent", deliveryId, toolResult: intentResult.result };
  }

  private async dispatchOpaqueReference(input: DispatchInput): Promise<DispatchResult> {
    const refResult = await this.callTool(
      input.toolConnection,
      input.toolName,
      { fieldKey: input.fieldKey, operation: input.operation, attachmentId: input.attachmentId },
      true,
      `ref-${input.idempotencyKey}`,
    );

    if (refResult.status !== "success") {
      return { status: "failed", code: "REFERENCE_FAILED", message: refResult.error };
    }

    const deliveryId = await this.repo.saveDelivery({
      attachmentId: input.attachmentId,
      operation: input.operation,
      publishedVersionId: input.publishedVersionId,
      idempotencyKey: input.idempotencyKey,
      mode: "opaque_reference",
      outcome: "success",
    });

    return { status: "success", mode: "opaque_reference", deliveryId, toolResult: refResult.result };
  }
}
