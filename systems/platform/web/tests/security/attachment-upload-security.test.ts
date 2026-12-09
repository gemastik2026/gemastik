import { describe, expect, it } from "vitest";
import { inspectAttachment } from "@/lib/gov-agent/attachments/inspection";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";
import type {
  AttachmentRecord,
  AttachmentRepository,
} from "@/lib/gov-agent/attachments/repository";
import type { StorageOps } from "@/lib/gov-agent/attachments/service";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);

function makeRecord(overrides: Partial<AttachmentRecord> = {}): AttachmentRecord {
  return {
    conversationId: crypto.randomUUID(),
    state: "uploading",
    objectRef: "staging/path",
    objectIv: null,
    objectAuthenticationTag: null,
    declaredMime: "application/pdf",
    detectedMime: null,
    byteSize: 0,
    safeFailureCode: null,
    checksum: "a".repeat(64),
    displayName: "test.pdf",
    expiresAt: new Date().toISOString(),
    ...overrides,
  };
}

function nullRepo(): AttachmentRepository {
  return {
    createAttachment: async () => {
      throw new Error("unexpected");
    },
    loadOwnedAttachment: async () => null,
    updateAttachmentState: async () => {
      throw new Error("unexpected");
    },
    updateAttachment: async () => {
      throw new Error("unexpected");
    },
    deleteAttachment: async () => {
      throw new Error("unexpected");
    },
    touchSession: async () => {
      throw new Error("unexpected");
    },
    enqueueJob: async () => {
      throw new Error("unexpected");
    },
    lockReview: async () => {
      throw new Error("unexpected");
    },
    loadArtifact: async () => null,
    replaceReview: async () => 1,
    listPreparedAttachments: async () => [],
    hasUndeliveredLockedReview: async () => false,
    linkDelivery: async () => {
      throw new Error("unexpected");
    },
    invalidateReview: async () => {
      throw new Error("unexpected");
    },
    upsertPendingArtifact: async () => {
      throw new Error("unexpected");
    },
    completeArtifact: async () => {
      throw new Error("unexpected");
    },
    failArtifact: async () => {
      throw new Error("unexpected");
    },
    loadAttachmentLinks: async () => {
      throw new Error("unexpected");
    },
    getCurrentReviewVersion: async () => {
      throw new Error("unexpected");
    },
    loadDelivery: async () => {
      throw new Error("unexpected");
    },
    saveDelivery: async () => {
      throw new Error("unexpected");
    },
    listLinkedFormAttachments: async () => {
      throw new Error("unexpected");
    },
  };
}

function nullStorage(): StorageOps {
  return {
    createSignedUploadUrl: async () => {
      throw new Error("unexpected");
    },
    download: async () => {
      throw new Error("unexpected");
    },
    upload: async () => {
      throw new Error("unexpected");
    },
    remove: async () => {
      throw new Error("unexpected");
    },
  };
}

describe("attachment upload security", () => {
  describe("MIME inspection edge cases", () => {
    it("accepts a 49.2 MiB PDF", () => {
      const bytes = new Uint8Array(Math.floor(49.2 * 1024 * 1024));
      bytes.set(new TextEncoder().encode("%PDF-1.7"), 0);
      bytes.set(new TextEncoder().encode("%%EOF"), bytes.length - 5);

      expect(() => inspectAttachment(bytes, "application/pdf")).not.toThrow();
    });

    it("rejects a file larger than 50 MiB", () => {
      expect(() =>
        inspectAttachment(new Uint8Array(50 * 1024 * 1024 + 1), "application/octet-stream"),
      ).toThrow(expect.objectContaining({ code: "FILE_TOO_LARGE" }));
    });

    it("rejects MIME mismatch between declared and detected", () => {
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(() => inspectAttachment(pngBytes, "application/pdf")).toThrow(
        expect.objectContaining({ code: "MIME_MISMATCH" }),
      );
    });
  });

  describe("binding isolation", () => {
    it("rejects finalize with wrong binding", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "wrong-binding",
          idempotencyKey: crypto.randomUUID(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("retry safety", () => {
    it("rejects retry from ready state", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () =>
        makeRecord({ state: "ready", objectRef: "final/path", safeFailureCode: null });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.retryProcessing({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });

    it("rejects retry from uploading state", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () =>
        makeRecord({ state: "uploading", objectRef: "staging/path", safeFailureCode: null });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.retryProcessing({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });

    it("rejects retry with non-retryable code", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () =>
        makeRecord({ state: "failed", objectRef: "final/path", safeFailureCode: "MIME_MISMATCH" });
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.retryProcessing({
          conversationId: crypto.randomUUID(),
          attachmentId: crypto.randomUUID(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_RETRYABLE" }));
    });
  });

  describe("idempotency enforcement", () => {
    it("skips finalization for already-completed attachment", async () => {
      let called = false;
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () =>
        makeRecord({ state: "ready", objectRef: "final/path" });
      repo.updateAttachment = async () => {};
      repo.upsertPendingArtifact = async () => {};
      repo.failArtifact = async () => {};
      repo.completeArtifact = async () => {};
      repo.enqueueJob = async () => {};
      const storage = nullStorage();
      storage.download = async () => {
        called = true;
        return { data: null, error: new Error("should not be called") };
      };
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
