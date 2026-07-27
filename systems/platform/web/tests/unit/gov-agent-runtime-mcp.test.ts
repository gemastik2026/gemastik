import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { WorkflowSnapshot } from "@/lib/gov-agent/contracts";

const mocks = vi.hoisted(() => ({
  callRuntimeMcpTool: vi.fn(),
  callRuntimeMcpToolForServerParsing: vi.fn(),
  readSensitiveValue: vi.fn(),
  loadAttachmentDocuments: vi.fn(),
}));

vi.mock("@/lib/mcp/service", () => ({
  callRuntimeMcpTool: mocks.callRuntimeMcpTool,
  callRuntimeMcpToolForServerParsing:
    mocks.callRuntimeMcpToolForServerParsing,
}));

vi.mock("@/lib/gov-agent/vault", () => ({
  readSensitiveValue: mocks.readSensitiveValue,
}));

vi.mock("@/lib/gov-agent/attachments/runtime", () => ({
  loadAttachmentDocuments: mocks.loadAttachmentDocuments,
}));

import { confirmAndDispatchMcp } from "@/lib/gov-agent/runtime-mcp";

const conversationId = "00000000-0000-4000-8000-000000000001";
const attachmentId = "00000000-0000-4000-8000-000000000002";
const confirmationId = "00000000-0000-4000-8000-000000000003";
const fieldReference = "00000000-0000-4000-8000-000000000004";
const checksum = "a".repeat(64);

function live(): LiveGovAgent {
  return {
    institutionId: "00000000-0000-4000-8000-000000000010",
    agentId: "00000000-0000-4000-8000-000000000011",
    agentLockVersion: 1,
    name: "PPID",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: [],
    knowledge: [],
    tools: [
      {
        id: "00000000-0000-4000-8000-000000000012",
        ownerScope: "institution",
        connectionId: "00000000-0000-4000-8000-000000000013",
        name: "ppid.create_information_request",
        runtimeName: "ppid.create_information_request",
        description: "Create request",
        inputSchema: {
          type: "object",
          properties: {
            nama_lengkap: { type: "string" },
            idempotency_key: { type: "string" },
            ktp: { type: "object" },
          },
          required: ["nama_lengkap", "idempotency_key", "ktp"],
        },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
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
                allowedMimeTypes: ["application/pdf"],
                maxBytesPerFile: 5_242_880,
                maxTotalBytes: 5_242_880,
                uploadMode: "direct",
                adapterPolicyRef: null,
              },
            ],
          },
        ],
        available: true,
        unavailableReason: null,
      },
    ],
  };
}

function snapshot(): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    state: "awaiting_confirmation",
    intent: "submit",
    selectedSkillId: null,
    sensitiveRefs: { nama_lengkap: fieldReference },
    completedFields: ["nama_lengkap"],
    pendingPrompt: null,
    confirmationId,
    mutationActionId: null,
    caseReference: null,
    reviewVersion: 1,
    operation: "ppid.create_information_request",
    attachmentRefs: [
      {
        attachmentId,
        displayName: "ktp.pdf",
        detectedMime: "application/pdf",
        byteSize: 16,
        checksum,
        fieldKey: "ktp",
        purpose: "form",
      },
    ],
  };
}

describe("confirmAndDispatchMcp document routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readSensitiveValue.mockResolvedValue("Warga Uji");
  });

  it("decrypts the owned attachment and sends its verified envelope to MCP", async () => {
    const documentBytes = new Uint8Array(16).fill(7);
    mocks.loadAttachmentDocuments.mockResolvedValue([
      {
        id: attachmentId,
        state: "ready",
        displayName: "ktp.pdf",
        detectedMime: "application/pdf",
        byteSize: documentBytes.byteLength,
        checksum,
        bytes: documentBytes,
      },
    ]);
    mocks.callRuntimeMcpToolForServerParsing.mockResolvedValue({
      status: "success",
      retryable: false,
      result: {
        structuredContent: {
          success: true,
          data: { ticket_number: "001/PPID/VII/2026" },
        },
      },
    });

    const result = await confirmAndDispatchMcp({
      conversationId,
      live: live(),
      snapshot: snapshot(),
      operation: "ppid.create_information_request",
      reviewVersion: 1,
    });

    expect(mocks.readSensitiveValue).toHaveBeenCalledWith({
      id: fieldReference,
      conversationId,
      purpose: "field_collection",
      fieldKey: "nama_lengkap",
    });
    expect(
      mocks.callRuntimeMcpToolForServerParsing,
    ).toHaveBeenCalledWith({
      qualifiedName: "ppid.create_information_request",
      input: {
        nama_lengkap: "Warga Uji",
        idempotency_key: confirmationId,
        ktp: {
          data: Buffer.from(new Uint8Array(16).fill(7)).toString("base64"),
          sha256: checksum,
          filename: "ktp.pdf",
          mime_type: "application/pdf",
        },
      },
      mutation: true,
      confirmed: true,
      idempotencyKey: confirmationId,
    });
    expect(result).toEqual({
      outcome: "submitted",
      message:
        "Pengajuan berhasil dikirim. Nomor referensi Anda: 001/PPID/VII/2026.",
      mutationActionId: confirmationId,
    });
    expect(documentBytes).toEqual(new Uint8Array(16));
  });

  it("does not call MCP when a required document is absent", async () => {
    const withoutDocument = snapshot();
    withoutDocument.attachmentRefs = [];

    await expect(confirmAndDispatchMcp({
      conversationId,
      live: live(),
      snapshot: withoutDocument,
      operation: "ppid.create_information_request",
      reviewVersion: 1,
    })).resolves.toMatchObject({
      outcome: "handoff",
      message: "Dokumen wajib KTP belum tersedia.",
    });

    expect(mocks.loadAttachmentDocuments).not.toHaveBeenCalled();
    expect(mocks.callRuntimeMcpToolForServerParsing).not.toHaveBeenCalled();
  });
});
