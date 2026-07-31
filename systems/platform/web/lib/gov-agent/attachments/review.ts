import type { AttachmentRepository } from "./repository";

export type ReviewAttachmentLock = {
  id: string;
  checksum: string;
  fieldKey: string;
};

export type SaveReviewInput = {
  conversationId: string;
  bindingHash: string;
  operation: string;
  fieldKeys: Record<string, string[]>;
  expectedReviewVersion: number;
};

export type LockReviewInput = {
  conversationId: string;
  bindingHash: string;
  operation: string;
  reviewVersion: number;
  attachments: ReviewAttachmentLock[];
};

export type SaveReviewResult = {
  reviewVersion: number;
};

const CHECKSUM_RE = /^[a-f0-9]{64}$/;

export async function saveAttachmentReview(
  repo: AttachmentRepository,
  input: SaveReviewInput,
): Promise<SaveReviewResult> {
  const assignments = Object.entries(input.fieldKeys).flatMap(
    ([fieldKey, attachmentIds]) =>
      attachmentIds.map((attachmentId) => ({ attachmentId, fieldKey })),
  );
  if (assignments.length === 0) throw new Error("NO_ATTACHMENTS");

  for (const { attachmentId } of assignments) {
    const attachment = await repo.loadOwnedAttachment({
      conversationId: input.conversationId,
      attachmentId,
      bindingHash: input.bindingHash,
    });
    if (!attachment) {
      throw new Error(`ATTACHMENT_NOT_FOUND: ${attachmentId}`);
    }
    if (attachment.state !== "ready" && attachment.state !== "attached_to_form") {
      throw new Error(`ATTACHMENT_NOT_READY: ${attachmentId}`);
    }
    if (!CHECKSUM_RE.test(attachment.checksum)) {
      throw new Error(`INVALID_CHECKSUM: ${attachmentId}`);
    }
  }

  const reviewVersion = await repo.replaceReview({
    conversationId: input.conversationId,
    operation: input.operation,
    expectedReviewVersion: input.expectedReviewVersion,
    assignments,
  });
  return { reviewVersion };
}

export async function lockAttachmentReview(
  repo: AttachmentRepository,
  input: LockReviewInput,
): Promise<void> {
  if (input.attachments.length === 0) {
    throw new Error("NO_ATTACHMENTS");
  }

  for (const att of input.attachments) {
    if (!CHECKSUM_RE.test(att.checksum)) {
      throw new Error(`INVALID_CHECKSUM: ${att.id}`);
    }
  }

  await repo.lockReview({
    conversationId: input.conversationId,
    operation: input.operation,
    reviewVersion: input.reviewVersion,
  });
}
