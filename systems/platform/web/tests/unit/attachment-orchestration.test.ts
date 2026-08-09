import { describe, expect, it, vi } from "vitest";
import { prepareMcpAttachments, readTurnAttachments } from "@/lib/gov-agent/attachments/orchestration";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { OperationDocumentPolicy } from "@/lib/agents/types";

function makeRepo(): AttachmentRepository {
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
  } as unknown as AttachmentRepository;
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
      } as OperationDocumentPolicy,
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

describe("prepareMcpAttachments", () => {
  it("validates and persists valid assignments", async () => {
    const repo = makeRepo();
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

  it("canonicalizes an MCP tool name before persisting a prepared review", async () => {
    const repo = makeRepo();
    const base = makeLive();
    const qualifiedOperation = "ppid/ppid.create_information_request";
    const live = {
      ...base,
      documentPolicies: [{
        ...base.documentPolicies[0]!,
        operation: qualifiedOperation,
      }],
      tools: [{
        id: "tool-1",
        ownerScope: "institution",
        connectionId: "connection-1",
        name: "ppid.create_information_request",
        runtimeName: qualifiedOperation,
        description: "",
        inputSchema: {},
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      }],
    } as LiveGovAgent;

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
    expect(repo.replaceReview).toHaveBeenCalledWith({
      conversationId: "conv-1",
      operation: qualifiedOperation,
      expectedReviewVersion: 0,
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
    });
  });

  it("rejects unknown operation without persisting", async () => {
    const repo = makeRepo();
    const live = makeLive();

    const result = await prepareMcpAttachments({
      conversationId: "conv-1",
      operation: "unknown.op",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      expectedReviewVersion: 0,
      attachments: [makeImage("att-1")],
      live,
      repository: repo,
    });

    expect(result.status).toBe("invalid");
    expect(repo.replaceReview).not.toHaveBeenCalled();
  });

  it("never decrypts or sends bytes", async () => {
    const repo = makeRepo();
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

    if (result.status !== "prepared") throw new Error("expected prepared");
    for (const assignment of result.assignments) {
      expect(assignment).toHaveProperty("displayName");
      expect(assignment).toHaveProperty("detectedMime");
      expect(assignment).not.toHaveProperty("bytes");
      expect(assignment).not.toHaveProperty("ciphertext");
    }
  });

  it("returns invalid when validation fails", async () => {
    const repo = makeRepo();
    const live = makeLive();

    const result = await prepareMcpAttachments({
      conversationId: "conv-1",
      operation: "ppid.create_information_request",
      assignments: [],
      expectedReviewVersion: 0,
      attachments: [],
      live,
      repository: repo,
    });

    expect(result.status).toBe("invalid");
    expect(repo.replaceReview).not.toHaveBeenCalled();
  });
});

describe("readTurnAttachments", () => {
  it("returns empty for no attachment IDs", async () => {
    const result = await readTurnAttachments({
      conversationId: "conv-1",
      attachmentIds: [],
      attachments: [],
    });

    expect(result.text).toBe("");
    expect(result.citations).toHaveLength(0);
  });
});
