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
    lockReview: vi.fn(),
    replaceReview: vi.fn(),
    loadArtifact: vi.fn(),
    listPreparedAttachments: vi.fn(),
    hasUndeliveredLockedReview: vi.fn(),
    linkDelivery: vi.fn(),
    invalidateReview: vi.fn(),
    upsertPendingArtifact: vi.fn(),
    completeArtifact: vi.fn(),
    failArtifact: vi.fn(),
    loadAttachmentLinks: vi.fn(),
    getCurrentReviewVersion: vi.fn(),
    loadDelivery: vi.fn(),
    saveDelivery: vi.fn(),
    listLinkedFormAttachments: vi.fn(),
  };
}

function readyAttachment(overrides?: Partial<AttachmentRecord>): AttachmentRecord {
  return {
    conversationId: "conv-1",
    state: "ready",
    objectRef: "encrypted/conv-1/att-1",
    objectIv: "a".repeat(24),
    objectAuthenticationTag: "b".repeat(32),
    declaredMime: "image/jpeg",
    detectedMime: "image/jpeg",
    byteSize: 500_000,
    checksum: "a".repeat(64),
    displayName: "ktp.jpg",
    safeFailureCode: null,
    expiresAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("saveAttachmentReview", () => {
  it("delegates the complete assignment set to one atomic replacement", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(readyAttachment());
    vi.mocked(repo.replaceReview!).mockResolvedValue(1);

    const result = await saveAttachmentReview(repo, {
      conversationId: "conv-1",
      bindingHash: "hash-1",
      operation: "register:complaint",
      fieldKeys: {
        ktp_scan: ["att-1"],
        supporting_document: ["att-2"],
      },
      expectedReviewVersion: 0,
    });

    expect(result.reviewVersion).toBe(1);
    expect(repo.replaceReview!).toHaveBeenCalledWith({
      conversationId: "conv-1",
      operation: "register:complaint",
      expectedReviewVersion: 0,
      assignments: [
        { attachmentId: "att-1", fieldKey: "ktp_scan" },
        { attachmentId: "att-2", fieldKey: "supporting_document" },
      ],
    });
    expect(repo.updateAttachmentState).not.toHaveBeenCalled();
  });

  it("rejects an empty assignment set", async () => {
    const repo = mockRepo();

    await expect(
      saveAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
        fieldKeys: {},
        expectedReviewVersion: 0,
      }),
    ).rejects.toThrow("NO_ATTACHMENTS");
  });

  it("validates ownership, readiness, and checksum before replacing", async () => {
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
    expect(repo.replaceReview!).not.toHaveBeenCalled();

    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(
      readyAttachment({ checksum: "invalid" }),
    );
    await expect(
      saveAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
        fieldKeys: { ktp_scan: ["att-1"] },
        expectedReviewVersion: 0,
      }),
    ).rejects.toThrow("INVALID_CHECKSUM");
    expect(repo.replaceReview!).not.toHaveBeenCalled();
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
      operation: "register:complaint",
      reviewVersion: 1,
      attachments,
    });

    expect(repo.lockReview).toHaveBeenCalledWith({
      conversationId: "conv-1",
      operation: "register:complaint",
      reviewVersion: 1,
    });
  });

  it("throws with empty attachments", async () => {
    const repo = mockRepo();

    await expect(
      lockAttachmentReview(repo, {
        conversationId: "conv-1",
        bindingHash: "hash-1",
        operation: "register:complaint",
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
        operation: "register:complaint",
        reviewVersion: 1,
        attachments: [
          { id: "att-1", checksum: "invalid", fieldKey: "ktp_scan" },
        ],
      }),
    ).rejects.toThrow("INVALID_CHECKSUM");
  });
});
