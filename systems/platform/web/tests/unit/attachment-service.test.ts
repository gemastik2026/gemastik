import { describe, expect, it, vi } from "vitest";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import { AttachmentServiceImpl, type StorageOps } from "@/lib/gov-agent/attachments/service";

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
    loadArtifact: vi.fn(),
    replaceReview: vi.fn(),
    listPreparedAttachments: vi.fn(),
    hasUndeliveredLockedReview: vi.fn().mockResolvedValue(false),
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

function mockStorage(): StorageOps {
  return {
    createSignedUploadUrl: vi.fn().mockResolvedValue({
      data: { signedUrl: "https://storage.example.com/upload" },
      error: null,
    }),
    download: vi.fn(),
    upload: vi.fn().mockResolvedValue({ error: null }),
    remove: vi.fn().mockResolvedValue({ error: null }),
  };
}

describe("AttachmentService", () => {
  describe("createUploadIntent", () => {
    it("creates an attachment and returns signed URL", async () => {
      const repo = mockRepo();
      repo.createAttachment = vi.fn().mockResolvedValue({ id: crypto.randomUUID() });
      const storage = mockStorage();
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      const result = await svc.createUploadIntent({
        conversationId: crypto.randomUUID(),
        bindingHash: "hash",
        displayName: "test.pdf",
        declaredMime: "application/pdf",
        declaredBytes: 1024,
        idempotencyKey: crypto.randomUUID(),
      });
      expect(result.attachmentId).toBeDefined();
      expect(result.uploadUrl).toContain("http");
      expect(repo.createAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ id: result.attachmentId }),
      );
      expect(storage.createSignedUploadUrl).toHaveBeenCalledOnce();
    });

    it("creates an upload intent for a 49.2 MiB document", async () => {
      const repo = mockRepo();
      repo.createAttachment = vi.fn().mockResolvedValue({ id: crypto.randomUUID() });
      const storage = mockStorage();
      const svc = new AttachmentServiceImpl(repo, storage, testKey);

      await expect(
        svc.createUploadIntent({
          conversationId: crypto.randomUUID(),
          bindingHash: "hash",
          displayName: "sosialisasi.pdf",
          declaredMime: "application/pdf",
          declaredBytes: Math.floor(49.2 * 1024 * 1024),
          idempotencyKey: crypto.randomUUID(),
        }),
      ).resolves.toMatchObject({ uploadUrl: expect.any(String) });
    });

    it("rejects files over 50 MiB", async () => {
      const repo = mockRepo();
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await expect(
        svc.createUploadIntent({
          conversationId: crypto.randomUUID(),
          bindingHash: "hash",
          displayName: "large.bin",
          declaredMime: "application/octet-stream",
          declaredBytes: 50 * 1024 * 1024 + 1,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "FILE_TOO_LARGE" }));
      expect(repo.createAttachment).not.toHaveBeenCalled();
    });
  });

  describe("finalizeUpload", () => {
    it("finalizes native images as ready without a parse job and removes staging", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "uploading",
        objectRef: "staging/path",
        declaredMime: "image/png",
        byteSize: 8,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      repo.updateAttachment = vi.fn();
      repo.updateAttachmentState = vi.fn();
      repo.enqueueJob = vi.fn();

      const storage = mockStorage();
      storage.download = vi.fn().mockResolvedValue({
        data: new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])]),
        error: null,
      });

      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      const attachmentId = crypto.randomUUID();
      await expect(
        svc.finalizeUpload({
          conversationId: crypto.randomUUID(),
          attachmentId,
          bindingHash: "hash",
          idempotencyKey: crypto.randomUUID(),
        }),
      ).resolves.not.toThrow();

      expect(storage.download).toHaveBeenCalledOnce();
      expect(storage.upload).toHaveBeenCalledOnce();
      expect(repo.updateAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ state: "ready", detectedMime: "image/png" }),
      );
      expect(repo.enqueueJob).not.toHaveBeenCalled();
      expect(storage.remove).toHaveBeenCalledWith(["staging/path"]);
    });

    it("finalizes documents as ready, creates an artifact, and queues parsing", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "uploading",
        objectRef: "staging/path",
        declaredMime: "text/plain",
        byteSize: 5,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const storage = mockStorage();
      storage.download = vi.fn().mockResolvedValue({ data: new Blob(["hello"]), error: null });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      const attachmentId = crypto.randomUUID();
      await svc.finalizeUpload({
        conversationId: crypto.randomUUID(),
        attachmentId,
        bindingHash: "hash",
        idempotencyKey: crypto.randomUUID(),
      });
      expect(repo.updateAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ state: "ready" }),
      );
      expect(repo.upsertPendingArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId }),
      );
      expect(repo.enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId, jobKind: "parse_document" }),
      );
      expect(storage.remove).toHaveBeenCalledWith(["staging/path"]);
    });

    it("keeps a ready original and records artifact failure when parse enqueue fails", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "uploading",
        objectRef: "staging/path",
        declaredMime: "text/plain",
        byteSize: 5,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      repo.enqueueJob = vi.fn().mockRejectedValue(new Error("queue unavailable"));
      const storage = mockStorage();
      storage.download = vi.fn().mockResolvedValue({ data: new Blob(["hello"]), error: null });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
          idempotencyKey: crypto.randomUUID(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "TRANSIENT_ERROR" }));
      expect(repo.updateAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ state: "ready" }),
      );
      expect(repo.failArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ safeFailureCode: "TRANSIENT_ERROR" }),
      );
    });

    it("repairs document context on a later finalize after artifact setup fails", async () => {
      const attachmentId = crypto.randomUUID();
      const attachment = {
        conversationId: crypto.randomUUID(),
        state: "uploading" as const,
        objectRef: "staging/path",
        declaredMime: "text/plain",
        byteSize: 5,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockImplementation(async () => attachment);
      repo.updateAttachment = vi.fn().mockImplementation(async (update) => {
        Object.assign(attachment, update);
      });
      repo.loadArtifact = vi.fn().mockResolvedValue(null);
      repo.upsertPendingArtifact = vi
        .fn()
        .mockRejectedValueOnce(new Error("artifact database unavailable"))
        .mockResolvedValue(undefined);
      const storage = mockStorage();
      storage.download = vi.fn().mockResolvedValue({ data: new Blob(["hello"]), error: null });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      const input = {
        conversationId: attachment.conversationId,
        attachmentId,
        bindingHash: "hash",
        idempotencyKey: crypto.randomUUID(),
      };

      await expect(svc.finalizeUpload(input)).rejects.toThrow("artifact database unavailable");
      expect(attachment.state).toBe("ready");

      await expect(svc.finalizeUpload(input)).resolves.toBeUndefined();
      expect(repo.upsertPendingArtifact).toHaveBeenCalledTimes(2);
      expect(repo.enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          attachmentId,
          jobKind: "parse_document",
        }),
      );
    });

    it("uses attachment-scoped parse job keys for matching document bytes", async () => {
      const attachmentIds = [crypto.randomUUID(), crypto.randomUUID()];
      const keys: string[] = [];

      for (const attachmentId of attachmentIds) {
        const repo = mockRepo();
        repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
          conversationId: crypto.randomUUID(),
          state: "uploading",
          objectRef: `staging/${attachmentId}`,
          declaredMime: "text/plain",
          byteSize: 5,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        const storage = mockStorage();
        storage.download = vi.fn().mockResolvedValue({ data: new Blob(["hello"]), error: null });
        repo.enqueueJob = vi.fn().mockImplementation(async ({ idempotencyKey }) => {
          keys.push(idempotencyKey);
        });
        const svc = new AttachmentServiceImpl(repo, storage, testKey);
        await svc.finalizeUpload({
          conversationId: crypto.randomUUID(),
          attachmentId,
          bindingHash: "hash",
          idempotencyKey: crypto.randomUUID(),
        });
      }

      expect(keys).toHaveLength(2);
      expect(new Set(keys).size).toBe(2);
      expect(keys).toEqual(
        expect.arrayContaining([
          expect.stringContaining(attachmentIds[0]),
          expect.stringContaining(attachmentIds[1]),
        ]),
      );
    });

    it("skips finalization for already-processed attachments", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "ready",
        objectRef: "final/path",
        declaredMime: "text/plain",
        byteSize: 5,
      });
      const storage = mockStorage();
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.finalizeUpload({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
        idempotencyKey: crypto.randomUUID(),
      });
      expect(storage.download).not.toHaveBeenCalled();
    });
  });

  describe("deleteAttachment", () => {
    it("removes staging for uploading attachment", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "uploading",
        objectRef: "staging/path",
      });
      repo.hasUndeliveredLockedReview = vi.fn().mockResolvedValue(false);
      repo.deleteAttachment = vi.fn().mockResolvedValue(true);
      const storage = mockStorage();
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.deleteAttachment({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
      });
      expect(repo.deleteAttachment).toHaveBeenCalledOnce();
      expect(storage.remove).toHaveBeenCalledOnce();
    });

    it("rejects deletion when an undelivered review holds a lock", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "ready",
        objectRef: "encrypted/original",
      });
      repo.hasUndeliveredLockedReview = vi.fn().mockResolvedValue(true);
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "ATTACHMENT_REVIEW_LOCKED" }));
      expect(repo.deleteAttachment).not.toHaveBeenCalled();
    });

    it("rejects deletion of non-existent attachment", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue(null);
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("retryProcessing", () => {
    it("retries only failed attachments with retryable code", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "ready",
      });
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await expect(
        svc.retryProcessing({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });

    it("retries failed attachments", async () => {
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "failed",
        safeFailureCode: "TRANSIENT_ERROR",
      });
      repo.updateAttachmentState = vi.fn();
      repo.enqueueJob = vi.fn();
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await svc.retryProcessing({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
      });
      expect(repo.updateAttachmentState).toHaveBeenCalled();
      expect(repo.enqueueJob).toHaveBeenCalled();
    });

    it("requeues a retryable failed document artifact without changing the ready original", async () => {
      const attachmentId = crypto.randomUUID();
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "ready",
        safeFailureCode: null,
      });
      repo.loadArtifact = vi.fn().mockResolvedValue({
        attachmentId,
        processingState: "failed",
        safeFailureCode: "TRANSIENT_ERROR",
      });
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);
      await svc.retryProcessing({
        conversationId: crypto.randomUUID(),
        attachmentId,
        bindingHash: "hash",
      });
      expect(repo.updateAttachmentState).not.toHaveBeenCalled();
      expect(repo.upsertPendingArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId }),
      );
      expect(repo.enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId, jobKind: "parse_document" }),
      );
    });

    it("uses a fresh parse job key after a prior document job has failed", async () => {
      const attachmentId = crypto.randomUUID();
      const checksum = "a".repeat(64);
      const existingKeys = new Set([`parse-${checksum}`]);
      const repo = mockRepo();
      repo.loadOwnedAttachment = vi.fn().mockResolvedValue({
        conversationId: crypto.randomUUID(),
        state: "ready",
        checksum,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      repo.loadArtifact = vi.fn().mockResolvedValue({
        attachmentId,
        processingState: "failed",
        safeFailureCode: "TRANSIENT_ERROR",
      });
      repo.enqueueJob = vi.fn().mockImplementation(async ({ idempotencyKey }) => {
        if (existingKeys.has(idempotencyKey)) {
          throw Object.assign(new Error("duplicate job key"), { code: "23505" });
        }
        existingKeys.add(idempotencyKey);
      });
      const svc = new AttachmentServiceImpl(repo, mockStorage(), testKey);

      await expect(
        svc.retryProcessing({
          conversationId: crypto.randomUUID(),
          attachmentId,
          bindingHash: "hash",
        }),
      ).resolves.toBeUndefined();

      expect(repo.updateAttachmentState).not.toHaveBeenCalled();
      expect(existingKeys).toHaveLength(2);
      expect([...existingKeys]).toEqual(
        expect.arrayContaining([
          expect.stringMatching(new RegExp(`^parse-retry-${attachmentId}-`)),
        ]),
      );
    });
  });
});
