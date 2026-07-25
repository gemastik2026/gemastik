import { describe, expect, it } from "vitest";
import { AttachmentInspectionError } from "@/lib/gov-agent/attachments/inspection";
import { inspectAttachment } from "@/lib/gov-agent/attachments/inspection";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { StorageOps } from "@/lib/gov-agent/attachments/service";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);

function nullRepo(): AttachmentRepository {
  return {
    createAttachment: async () => { throw new Error("unexpected"); },
    loadOwnedAttachment: async () => null,
    updateAttachmentState: async () => { throw new Error("unexpected"); },
    updateAttachment: async () => { throw new Error("unexpected"); },
    deleteAttachment: async () => { throw new Error("unexpected"); },
    touchSession: async () => { throw new Error("unexpected"); },
    enqueueJob: async () => { throw new Error("unexpected"); },
    saveReviewLinks: async () => { throw new Error("unexpected"); },
    lockReview: async () => { throw new Error("unexpected"); },
    loadAttachmentLinks: async () => { throw new Error("unexpected"); },
    getCurrentReviewVersion: async () => { throw new Error("unexpected"); },
    loadDelivery: async () => { throw new Error("unexpected"); },
    saveDelivery: async () => { throw new Error("unexpected"); },
  };
}

function nullStorage(): StorageOps {
  return {
    createSignedUploadUrl: async () => { throw new Error("unexpected"); },
    download: async () => { throw new Error("unexpected"); },
    upload: async () => { throw new Error("unexpected"); },
    remove: async () => { throw new Error("unexpected"); },
  };
}

describe("attachment upload security", () => {
  describe("MIME inspection edge cases", () => {
    it("rejects file larger than max size", () => {
      expect(() => inspectAttachment(new Uint8Array(21 * 1024 * 1024 + 1), "application/octet-stream"))
        .toThrowError(expect.objectContaining({ code: "FILE_TOO_LARGE" }));
    });

    it("rejects MIME mismatch between declared and detected", () => {
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(() => inspectAttachment(pngBytes, "application/pdf"))
        .toThrowError(expect.objectContaining({ code: "MIME_MISMATCH" }));
    });

    it("rejects invalid UTF-8 text", () => {
      const bad = new Uint8Array([0xff, 0xfe, 0x80]);
      expect(() => inspectAttachment(bad, "application/octet-stream"))
        .toThrowError(expect.objectContaining({ code: "INVALID_TEXT_ENCODING" }));
    });
  });

  describe("authorization enforcement", () => {
    it("rejects operations on non-existent attachments", async () => {
      const svc = new AttachmentServiceImpl(nullRepo(), nullStorage(), testKey);
      await expect(svc.finalizeUpload({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "unknown",
        idempotencyKey: crypto.randomUUID(),
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("rejects delete on non-existent attachment", async () => {
      const svc = new AttachmentServiceImpl(nullRepo(), nullStorage(), testKey);
      await expect(svc.deleteAttachment({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "unknown",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("retry safety", () => {
    it("rejects retry from ready state", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: crypto.randomUUID(),
        state: "ready",
        objectRef: "final/path",
        safeFailureCode: null,
      });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.retryProcessing({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });

    it("rejects retry from uploading state", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: crypto.randomUUID(),
        state: "uploading",
        objectRef: "staging/path",
        safeFailureCode: null,
      });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.retryProcessing({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });

    it("rejects retry with non-retryable code", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: crypto.randomUUID(),
        state: "failed",
        objectRef: "final/path",
        safeFailureCode: "MIME_MISMATCH",
      });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.retryProcessing({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });
  });

  describe("idempotency enforcement", () => {
    it("skips finalization for already-completed attachment", async () => {
      let called = false;
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: crypto.randomUUID(),
        state: "ready",
        objectRef: "final/path",
      });
      const storage = nullStorage();
      storage.download = async () => { called = true; return { data: null, error: new Error("should not be called") }; };
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.finalizeUpload({
        conversationId: crypto.randomUUID(),
        attachmentId: crypto.randomUUID(),
        bindingHash: "hash",
        idempotencyKey: crypto.randomUUID(),
      });
      expect(called).toBe(false);
    });
  });
});
