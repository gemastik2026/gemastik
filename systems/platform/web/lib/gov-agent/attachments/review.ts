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
  for (const [fieldKey, attachmentIds] of Object.entries(input.fieldKeys)) {
    for (const attachmentId of attachmentIds) {
      const attachment = await repo.loadOwnedAttachment({
        conversationId: input.conversationId,
        attachmentId,
        bindingHash: input.bindingHash,
      });
      if (!attachment) {
        throw new Error(`ATTACHMENT_NOT_FOUND: ${attachmentId}`);
      }
      if (attachment.state !== "ready") {
        throw new Error(`ATTACHMENT_NOT_READY: ${attachmentId}`);
      }
    }
  }

  const currentVersion = await repo.getCurrentReviewVersion(input.conversationId);
  if (currentVersion !== input.expectedReviewVersion) {
    throw new Error("VERSION_CONFLICT");
  }

  const newVersion = currentVersion + 1;

  for (const [fieldKey, attachmentIds] of Object.entries(input.fieldKeys)) {
    await repo.saveReviewLinks({
      conversationId: input.conversationId,
      fieldKey,
      operation: input.operation,
      attachmentIds,
      reviewVersion: newVersion,
    });

    for (const attachmentId of attachmentIds) {
      await repo.updateAttachmentState({
        attachmentId,
        state: "attached_to_form",
      });
    }
  }

  return { reviewVersion: newVersion };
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
    reviewVersion: input.reviewVersion,
    attachments: input.attachments,
  });
}
