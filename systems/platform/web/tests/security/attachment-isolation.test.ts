import { describe, expect, it } from "vitest";
import { AttachmentInspectionError } from "@/lib/gov-agent/attachments/inspection";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { StorageOps } from "@/lib/gov-agent/attachments/service";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);
const uuid = () => crypto.randomUUID();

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
    loadAttachmentLinks: async () => [],
    getCurrentReviewVersion: async () => 0,
    loadDelivery: async () => null,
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

describe("attachment isolation", () => {
  describe("cross-session isolation", () => {
    it("another binding cannot finalize an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.finalizeUpload({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "attacker-binding",
        idempotencyKey: uuid(),
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("another binding cannot delete an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.deleteAttachment({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "attacker-binding",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("another binding cannot retry an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.retryProcessing({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "attacker-binding",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("owner binding succeeds with valid attachment", async () => {
      const convId = uuid();
      const attId = uuid();
      const repo = nullRepo();
      repo.loadOwnedAttachment = async (input) => {
        if (input.bindingHash === "owner-binding") {
          return { conversationId: convId, state: "uploading", objectRef: "staging/path" };
        }
        return null;
      };
      const storage = nullStorage();
      storage.download = async () => ({ data: new Blob(["data"]), error: null });
      storage.upload = async () => ({ error: null });
      repo.updateAttachment = async () => {};
      repo.enqueueJob = async () => {};
      repo.touchSession = async () => {};
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await expect(svc.finalizeUpload({
        conversationId: convId,
        attachmentId: attId,
        bindingHash: "owner-binding",
        idempotencyKey: uuid(),
      })).resolves.not.toThrow();
    });
  });

  describe("forged attachment ID", () => {
    it("random attachment id cannot widen retrieval", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.finalizeUpload({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "hash",
        idempotencyKey: uuid(),
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("mismatched conversation and attachment id returns NOT_FOUND", async () => {
      const realConvId = uuid();
      const repo = nullRepo();
      repo.loadOwnedAttachment = async (input) => {
        if (input.attachmentId === "real-attachment" && input.conversationId === realConvId) {
          return { conversationId: realConvId, state: "uploading", objectRef: "staging/path" };
        }
        return null;
      };
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(svc.deleteAttachment({
        conversationId: uuid(),
        attachmentId: "real-attachment",
        bindingHash: "hash",
      })).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("expired upload", () => {
    it("fails finalization when download is unavailable (signed URL expired)", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: uuid(),
        state: "uploading",
        objectRef: "staging/expired-path",
      });
      const storage = nullStorage();
      storage.download = async () => ({ data: null, error: new Error("The resource could not be found") });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await expect(svc.finalizeUpload({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "hash",
        idempotencyKey: uuid(),
      })).rejects.toThrowError(expect.objectContaining({ code: "DOWNLOAD_FAILED" }));
    });

    it("sets expiresAt approximately 5 minutes from creation", async () => {
      let capturedExpiresAt: string | null = null;
      const repo = nullRepo();
      repo.createAttachment = async (input) => {
        capturedExpiresAt = input.expiresAt;
        return { id: uuid() };
      };
      const storage = nullStorage();
      storage.createSignedUploadUrl = async () => ({ data: { signedUrl: "https://example.com/upload" }, error: null });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.createUploadIntent({
        conversationId: uuid(),
        bindingHash: "hash",
        displayName: "test.pdf",
        declaredMime: "application/pdf",
        declaredBytes: 1024,
        idempotencyKey: uuid(),
      });
      expect(capturedExpiresAt).not.toBeNull();
      const expiresMs = new Date(capturedExpiresAt!).getTime();
      const nowMs = Date.now();
      expect(expiresMs - nowMs).toBeGreaterThan(4 * 60 * 1000);
      expect(expiresMs - nowMs).toBeLessThan(6 * 60 * 1000);
    });
  });

  describe("idempotencyKey as request binding", () => {
    it("signed upload URL is bound to the staging path containing conversationId", async () => {
      const convId = uuid();
      let capturedPath = "";
      const repo = nullRepo();
      repo.createAttachment = async (input) => {
        capturedPath = input.objectRef;
        return { id: uuid() };
      };
      const storage = nullStorage();
      storage.createSignedUploadUrl = async (path) => {
        expect(path).toContain(convId);
        return { data: { signedUrl: "https://example.com/upload" }, error: null };
      };
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.createUploadIntent({
        conversationId: convId,
        bindingHash: "hash",
        displayName: "test.pdf",
        declaredMime: "application/pdf",
        declaredBytes: 1024,
        idempotencyKey: uuid(),
      });
      expect(capturedPath).toContain(convId);
    });
  });
});
