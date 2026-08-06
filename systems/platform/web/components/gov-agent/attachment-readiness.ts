import type { ConversationAttachmentSummary } from "@/lib/gov-agent/contracts";
import type { ClientAttachment } from "./types";

type AttachmentReadiness = Pick<ClientAttachment, "uploadStatus" | "contextStatus">;

export function isAttachmentBlockingSend(
  attachment: AttachmentReadiness,
): boolean {
  return attachment.uploadStatus !== "ready"
    || attachment.contextStatus === "pending";
}

export function readyAttachmentIds(attachments: ClientAttachment[]): string[] {
  return attachments
    .filter((attachment) => attachment.uploadStatus === "ready" && attachment.attachmentId)
    .map((attachment) => attachment.attachmentId!);
}

const NATIVE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export function toConversationAttachmentSummary(
  attachment: ClientAttachment,
): ConversationAttachmentSummary | null {
  if (!attachment.attachmentId) return null;

  const detectedMime = attachment.file.type || "application/octet-stream";
  const contextKind =
    attachment.contextStatus === "unavailable"
      ? "unavailable"
      : NATIVE_IMAGE_MIMES.has(detectedMime)
        ? "native_image"
        : "document";

  return {
    id: attachment.attachmentId,
    displayName: attachment.file.name,
    detectedMime,
    byteSize: attachment.file.size,
    contextKind,
    contextState: attachment.contextStatus,
  };
}
