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
