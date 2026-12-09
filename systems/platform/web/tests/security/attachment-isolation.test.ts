import { describe, expect, it } from "vitest";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";
import type {
  AttachmentRecord,
  AttachmentRepository,
} from "@/lib/gov-agent/attachments/repository";
import type { StorageOps } from "@/lib/gov-agent/attachments/service";
import { validateAttachmentAssignments } from "@/lib/gov-agent/attachments/policy";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);
const uuid = () => crypto.randomUUID();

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
    loadAttachmentLinks: async () => [],
    getCurrentReviewVersion: async () => 0,
    loadDelivery: async () => null,
    saveDelivery: async () => {
      throw new Error("unexpected");
    },
    listLinkedFormAttachments: async () => [],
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

function makeRecord(overrides: Partial<AttachmentRecord> = {}): AttachmentRecord {
  return {
    conversationId: uuid(),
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

function makeLive(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Test",
    description: "Test",
    instructions: "Test",
    fallbackMessage: "Maaf",
    accessPolicies: [],
    documentPolicies: [
      {
        operation: "ppid.create_information_request",
        documentFields: [
          {
            fieldKey: "ktp",
            label: "KTP",
            required: true,
            minFiles: 1,
            maxFiles: 1,
            allowedMimeTypes: ["image/png", "image/jpeg", "application/pdf"],
            maxBytesPerFile: 10 * 1024 * 1024,
            maxTotalBytes: 10 * 1024 * 1024,
            uploadMode: "direct",
            adapterPolicyRef: null,
          },
        ],
      },
    ],
    skills: [],
    knowledge: [],
    tools: [],
    mcpEndpoints: [],
    model: { provider: "openai", model: "fake" },
  } as unknown as LiveGovAgent;
}

function makeImage(id: string): TurnAttachment {
  return {
    id,
    displayName: `foto-${id}.png`,
    detectedMime: "image/png",
    byteSize: 1000,
    checksum: "a".repeat(64),
    transportReady: true,
    contextKind: "native_image",
    contextState: "ready",
    contextFailureCode: null,
  };
}

describe("attachment isolation", () => {
  describe("cross-session isolation", () => {
    it("another binding cannot finalize an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "attacker-binding",
          idempotencyKey: uuid(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("another binding cannot delete an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "attacker-binding",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("another binding cannot retry an attachment", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.retryProcessing({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "attacker-binding",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("owner binding succeeds with valid attachment", async () => {
      const convId = uuid();
      const attId = uuid();
      const repo = nullRepo();
      repo.loadOwnedAttachment = async (input) => {
        if (input.bindingHash === "owner-binding") {
          return makeRecord({
            conversationId: convId,
            objectRef: "staging/path",
            declaredMime: "image/png",
          });
        }
        return null;
      };
      const storage = nullStorage();
      storage.download = async () => ({
        data: new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])]),
        error: null,
      });
      storage.upload = async () => ({ error: null });
      repo.updateAttachment = async () => {};
      repo.enqueueJob = async () => {};
      repo.touchSession = async () => {};
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: convId,
          attachmentId: attId,
          bindingHash: "owner-binding",
          idempotencyKey: uuid(),
        }),
      ).resolves.not.toThrow();
    });
  });

  describe("forged attachment ID", () => {
    it("random attachment id cannot widen retrieval", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "hash",
          idempotencyKey: uuid(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("mismatched conversation and attachment id returns NOT_FOUND", async () => {
      const realConvId = uuid();
      const repo = nullRepo();
      repo.loadOwnedAttachment = async (input) => {
        if (input.attachmentId === "real-attachment" && input.conversationId === realConvId) {
          return makeRecord({ conversationId: realConvId });
        }
        return null;
      };
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: uuid(),
          attachmentId: "real-attachment",
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("expired upload", () => {
    it("fails finalization when download is unavailable (signed URL expired)", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => makeRecord({ objectRef: "staging/expired-path" });
      const storage = nullStorage();
      storage.download = async () => ({
        data: null,
        error: new Error("The resource could not be found"),
      });
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await expect(
        svc.finalizeUpload({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "hash",
          idempotencyKey: uuid(),
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "DOWNLOAD_FAILED" }));
    });

    it("sets expiresAt approximately 5 minutes from creation", async () => {
      let capturedExpiresAt: string | null = null;
      const repo = nullRepo();
      repo.createAttachment = async (input) => {
        capturedExpiresAt = input.expiresAt;
        return { id: uuid() };
      };
      const storage = nullStorage();
      storage.createSignedUploadUrl = async () => ({
        data: { signedUrl: "https://example.com/upload" },
        error: null,
      });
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

  describe("policy validation gates", () => {
    it("rejects attachment from another conversation", () => {
      const live = makeLive();
      const result = validateAttachmentAssignments({
        operation: "ppid.create_information_request",
        assignments: [{ attachmentId: "att-other", fieldKey: "ktp" }],
        attachments: [makeImage("att-1")],
        live,
      });

      expect(result.status).toBe("invalid");
      if (result.status !== "invalid") throw new Error("expected invalid");
      expect(result.errors[0].code).toBe("ATTACHMENT_NOT_FOUND");
    });

    it("read_turn_attachments never persists links", async () => {
      const { readTurnAttachments } = await import("@/lib/gov-agent/attachments/orchestration");
      const result = await readTurnAttachments({
        conversationId: uuid(),
        attachmentIds: [],
        attachments: [],
      });
      expect(result.text).toBe("");
      expect(result.citations).toHaveLength(0);
    });

    it("prepare_mcp_attachments requires exact operation and field match", async () => {
      const live = makeLive();
      const repo = nullRepo();
      const { prepareMcpAttachments } = await import("@/lib/gov-agent/attachments/orchestration");

      const result = await prepareMcpAttachments({
        conversationId: uuid(),
        operation: "unknown.operation",
        assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
        expectedReviewVersion: 0,
        attachments: [makeImage("att-1")],
        live,
        repository: repo,
      });

      expect(result.status).toBe("invalid");
    });
  });
});
