import { describe, expect, it, vi } from "vitest";
import {
  saveAttachmentReview,
  lockAttachmentReview,
} from "@/lib/gov-agent/attachments/review";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { AttachmentRecord } from "@/lib/gov-agent/attachments/repository";

function mockRepo(): AttachmentRepository {
  return {
    createAttachment: vi.fn(),
    loadOwnedAttachment: vi.fn(),
    updateAttachmentState: vi.fn(),
    updateAttachment: vi.fn(),
    deleteAttachment: vi.fn(),
    touchSession: vi.fn(),
    enqueueJob: vi.fn(),
    saveReviewLinks: vi.fn(),
    lockReview: vi.fn(),
    loadAttachmentLinks: vi.fn(),
    getCurrentReviewVersion: vi.fn(),
    loadDelivery: vi.fn(),
    saveDelivery: vi.fn(),
  };
}

function readyAttachment(overrides?: Partial<AttachmentRecord>): AttachmentRecord {
  return {
    conversationId: "conv-1",
    state: "ready",
    objectRef: "encrypted/conv-1/att-1",
    declaredMime: "image/jpeg",
    byteSize: 500_000,
    checksum: "a".repeat(64),
    displayName: "ktp.jpg",
    safeFailureCode: null,
    ...overrides,
  };
}

describe("saveAttachmentReview", () => {
  it("saves review and increments version", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(readyAttachment());
    vi.mocked(repo.getCurrentReviewVersion).mockResolvedValue(0);

    const result = await saveAttachmentReview(repo, {
      conversationId: "conv-1",
      bindingHash: "hash-1",
      operation: "register:complaint",
      fieldKeys: { ktp_scan: ["att-1"] },
      expectedReviewVersion: 0,
    });

    expect(result.reviewVersion).toBe(1);
    expect(repo.saveReviewLinks).toHaveBeenCalledWith({
      conversationId: "conv-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      attachmentIds: ["att-1"],
      reviewVersion: 1,
    });
    expect(repo.updateAttachmentState).toHaveBeenCalledWith({
      attachmentId: "att-1",
      state: "attached_to_form",
    });
  });

  it("throws when attachment not found", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(null);

    await expect(
      saveAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
        fieldKeys: { ktp_scan: ["att-1"] },
        expectedReviewVersion: 0,
      }),
    ).rejects.toThrow("ATTACHMENT_NOT_FOUND");
  });

  it("throws when attachment is not ready", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(
      readyAttachment({ state: "uploading" }),
    );

    await expect(
      saveAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
        fieldKeys: { ktp_scan: ["att-1"] },
        expectedReviewVersion: 0,
      }),
    ).rejects.toThrow("ATTACHMENT_NOT_READY");
  });

  it("throws on version conflict", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(readyAttachment());
    vi.mocked(repo.getCurrentReviewVersion).mockResolvedValue(2);

    await expect(
      saveAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
        fieldKeys: { ktp_scan: ["att-1"] },
        expectedReviewVersion: 0,
      }),
    ).rejects.toThrow("VERSION_CONFLICT");
  });
});

describe("lockAttachmentReview", () => {
  it("stores exact ordered IDs, checksums, field keys", async () => {
    const repo = mockRepo();
    const attachments = [
      { id: "att-1", checksum: "a".repeat(64), fieldKey: "ktp_scan" },
      { id: "att-2", checksum: "b".repeat(64), fieldKey: "ktp_scan" },
    ];

    await lockAttachmentReview(repo, {
      conversationId: "conv-1",
      bindingHash: "hash-1",
      reviewVersion: 1,
      attachments,
    });

    expect(repo.lockReview).toHaveBeenCalledWith({
      conversationId: "conv-1",
      reviewVersion: 1,
      attachments,
    });
  });

  it("throws with empty attachments", async () => {
    const repo = mockRepo();

    await expect(
      lockAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        reviewVersion: 1,
        attachments: [],
      }),
    ).rejects.toThrow("NO_ATTACHMENTS");
  });

  it("throws when checksum is not 64 hex chars", async () => {
    const repo = mockRepo();

    await expect(
      lockAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        reviewVersion: 1,
        attachments: [
          { id: "att-1", checksum: "invalid", fieldKey: "ktp_scan" },
        ],
      }),
    ).rejects.toThrow("INVALID_CHECKSUM");
  });
});
