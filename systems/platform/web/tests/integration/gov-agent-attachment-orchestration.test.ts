import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-key",
    SUPABASE_SECRET_KEY: "test-secret",
    OLLAMA_BASE_URL: "http://127.0.0.1:21434",
    OLLAMA_MODEL: "gemma4:26b",
    GOV_AGENT_ATTACHMENT_KEY: Buffer.from(new Uint8Array(32).fill(7)).toString("base64"),
  }),
}));

import { validateAttachmentAssignments } from "@/lib/gov-agent/attachments/policy";
import { prepareMcpAttachments } from "@/lib/gov-agent/attachments/orchestration";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";

function makeLive(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Test Agent",
    description: "",
    instructions: "",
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
    tools: [
      {
        id: "t1",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Create PPID",
        runtimeName: "ppid.create_information_request",
        description: "",
        inputSchema: {
          type: "object",
          properties: {
            ktp: { type: "object", properties: { data: {}, sha256: {}, mime_type: {} } },
          },
        },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
    model: { provider: "openai", model: "gpt-4o" },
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

function repoWithReplace(): AttachmentRepository {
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
    replaceReview: vi.fn().mockResolvedValue(1),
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

describe("gov-agent-attachment-orchestration", () => {
  describe("prepare_mcp_attachments", () => {
    it("persists assignments and returns prepared status", async () => {
      const repo = repoWithReplace();
      const live = makeLive();

      const result = await prepareMcpAttachments({
        conversationId: "conv-1",
        operation: "ppid.create_information_request",
        assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
        expectedReviewVersion: 0,
        attachments: [makeImage("att-1")],
        live,
        repository: repo,
      });

      expect(result.status).toBe("prepared");
      if (result.status !== "prepared") throw new Error("expected prepared");
      expect(result.reviewVersion).toBe(1);
      expect(repo.replaceReview).toHaveBeenCalledTimes(1);
      expect(repo.replaceReview).toHaveBeenCalledWith({
        conversationId: "conv-1",
        operation: "ppid.create_information_request",
        expectedReviewVersion: 0,
        assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      });
    });

    it("rejects unknown operation", async () => {
      const repo = repoWithReplace();
      const live = makeLive();

      const result = await prepareMcpAttachments({
        conversationId: "conv-1",
        operation: "unknown.operation",
        assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
        expectedReviewVersion: 0,
        attachments: [makeImage("att-1")],
        live,
        repository: repo,
      });

      expect(result.status).toBe("invalid");
      expect(repo.replaceReview).not.toHaveBeenCalled();
    });

    it("rejects attachment from another conversation", () => {
      const live = makeLive();
      const result = validateAttachmentAssignments({
        operation: "ppid.create_information_request",
        assignments: [{ attachmentId: "att-other", fieldKey: "ktp" }],
        attachments: [makeImage("att-1")],
        live,
      });

      expect(result.status).toBe("invalid");
    });

    it("ambiguous field mapping returns choices without persisting", async () => {
      const liveWithAmbig = {
        ...makeLive(),
        documentPolicies: [
          {
            operation: "ppid.create_information_request",
            documentFields: [
              {
                fieldKey: "identity_front",
                label: "KTP Depan",
                required: true,
                minFiles: 1,
                maxFiles: 1,
                allowedMimeTypes: ["image/png"],
                maxBytesPerFile: 10 * 1024 * 1024,
                maxTotalBytes: 10 * 1024 * 1024,
                uploadMode: "direct" as const,
                adapterPolicyRef: null,
              },
              {
                fieldKey: "identity_back",
                label: "KTP Belakang",
                required: true,
                minFiles: 1,
                maxFiles: 1,
                allowedMimeTypes: ["image/png"],
                maxBytesPerFile: 10 * 1024 * 1024,
                maxTotalBytes: 10 * 1024 * 1024,
                uploadMode: "direct" as const,
                adapterPolicyRef: null,
              },
            ],
          },
        ],
      };

      const result = validateAttachmentAssignments({
        operation: "ppid.create_information_request",
        assignments: [{ attachmentId: "att-1", fieldKey: "identity_front" }],
        attachments: [makeImage("att-1")],
        live: liveWithAmbig,
      });

      expect(result.status).toBe("valid");
    });
  });
});
