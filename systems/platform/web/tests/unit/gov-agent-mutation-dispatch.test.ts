import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/mcp/service", () => ({
  callRuntimeMcpToolForServerParsing: vi.fn(),
}));

import {
  buildValidationArguments,
  createDispatchMutationFn,
} from "@/lib/gov-agent/mutation-dispatch";
import { callRuntimeMcpToolForServerParsing } from "@/lib/mcp/service";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

const mockedCall = vi.mocked(callRuntimeMcpToolForServerParsing);

beforeEach(() => {
  mockedCall.mockClear();
});

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "a1",
    agentLockVersion: 1,
    name: "Agen",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [
      {
        operation: "ppid_submit_request",
        documentFields: [
          {
            fieldKey: "ktp",
            label: "KTP",
            required: true,
            minFiles: 1,
            maxFiles: 2,
            allowedMimeTypes: ["application/pdf"],
            maxBytesPerFile: 5_000_000,
            maxTotalBytes: 10_000_000,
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
        name: "Submit",
        runtimeName: "ppid_submit_request",
        description: "",
        inputSchema: {
          type: "object",
          properties: {
            nik: { type: "string" },
            idempotency_key: { type: "string" },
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
  };
}

function liveWithoutDocumentPolicy(): LiveGovAgent {
  const base = live();
  return {
    ...base,
    documentPolicies: [],
    tools: [
      {
        ...base.tools[0],
        name: "ppid.create_objection",
        runtimeName: "ppid/ppid.create_objection",
        inputSchema: {
          type: "object",
          properties: {
            nomor_permohonan: { type: "string" },
            idempotency_key: { type: "string" },
          },
          required: ["nomor_permohonan", "idempotency_key"],
        },
        documentPolicies: [],
      },
    ],
  };
}

function institutionLive(): LiveGovAgent {
  const base = live();
  const operation = "dukcapil/dukcapil.submit_birth_certificate";
  return {
    ...base,
    documentPolicies: [
      {
        operation,
        documentFields: [
          {
            fieldKey: "birth_statement",
            label: "Surat keterangan lahir",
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
    skills: [
      {
        id: "birth-skill",
        name: "Akta Kelahiran",
        description: "",
        instructions: "",
        fields: [
          {
            id: "full-name",
            fieldKey: "full_name",
            label: "Nama lengkap",
            fieldType: "text",
            required: true,
            sortOrder: 1,
            validation: {},
          },
        ],
        runtimeMetadata: { submissionTool: operation },
        packageRevisionId: "rev-1",
      },
    ],
    tools: [
      {
        id: "birth-submit",
        ownerScope: "institution",
        connectionId: "c1",
        name: "dukcapil.submit_birth_certificate",
        runtimeName: operation,
        description: "",
        inputSchema: {
          type: "object",
          properties: {
            payload: { type: "object", additionalProperties: true },
            documents: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  field_key: { type: "string" },
                  filename: { type: "string" },
                  mime_type: { type: "string" },
                  size_bytes: { type: "integer" },
                  data: { type: "string" },
                  sha256: { type: "string" },
                },
              },
            },
            idempotency_key: { type: "string" },
          },
          required: ["payload", "documents", "idempotency_key"],
        },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
  };
}

function repoWithLocked(
  locked: Array<{
    attachmentId: string;
    fieldKey: string;
    lockedChecksum: string;
    checksum: string;
  }>,
) {
  return {
    listPreparedAttachments: vi.fn().mockResolvedValue(
      locked.map((l) => ({
        ...l,
        operation: "ppid_submit_request",
        reviewVersion: 1,
        displayName: "doc.pdf",
        detectedMime: "application/pdf",
        byteSize: 1000,
        lockedAt: new Date().toISOString(),
        invalidatedAt: null,
      })),
    ),
  } as unknown as AttachmentRepository;
}

function loadAttachmentDocumentsOverride(docs: Array<{ bytes: Uint8Array }>) {
  return async () =>
    docs.map((d) => ({
      id: "att-1",
      state: "ready" as const,
      displayName: "doc.pdf",
      detectedMime: "application/pdf",
      byteSize: d.bytes.byteLength,
      checksum: "a".repeat(64),
      bytes: d.bytes,
    }));
}

describe("dispatchMutation", () => {
  it("adds prepared document metadata to the validator draft from the live schema", () => {
    const result = buildValidationArguments({
      live: institutionLive(),
      operation: "dukcapil/dukcapil.submit_birth_certificate",
      arguments: { payload: { full_name: "Sari" } },
      preparedAttachments: [
        {
          attachmentId: "att-1",
          fieldKey: "birth_statement",
          operation: "dukcapil/dukcapil.submit_birth_certificate",
          reviewVersion: 1,
          displayName: "birth.pdf",
          detectedMime: "application/pdf",
          byteSize: 329,
          checksum: "a".repeat(64),
          lockedAt: null,
          lockedChecksum: null,
          invalidatedAt: null,
        },
      ],
    });

    expect(result).toEqual({
      payload: { full_name: "Sari" },
      documents: [
        {
          field_key: "birth_statement",
          filename: "birth.pdf",
          mime_type: "application/pdf",
          size_bytes: 329,
        },
      ],
    });
  });

  it("injects the confirmationId as idempotency key and parses the structured envelope", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: true, data: { ticket_number: "T-123" } } },
      retryable: false,
    });

    const repo = repoWithLocked([
      {
        attachmentId: "att-1",
        fieldKey: "ktp",
        lockedChecksum: "a".repeat(64),
        checksum: "a".repeat(64),
      },
    ]);
    const dispatch = createDispatchMutationFn(repo, {
      loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
    });

    const result = await dispatch({
      conversationId: "conv-1",
      live: live(),
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });

    expect(result.outcome).toBe("submitted");
    expect(result).toMatchObject({
      outcome: "submitted",
      ticketNumber: "T-123",
    });
    expect(result.message).toContain("T-123");
    const call = mockedCall.mock.calls[0][0];
    expect(call.mutation).toBe(true);
    expect(call.confirmed).toBe(true);
    expect(call.idempotencyKey).toBe("conf-1");
    expect((call.input as Record<string, unknown>).idempotency_key).toBe("conf-1");
    expect((call.input as Record<string, unknown>).nik).toBe("3201234567890001");
  });

  it("returns handoff outcome when the MCP result status is unknown", async () => {
    mockedCall.mockResolvedValue({ status: "unknown", retryable: true });
    const repo = repoWithLocked([
      {
        attachmentId: "att-1",
        fieldKey: "ktp",
        lockedChecksum: "a".repeat(64),
        checksum: "a".repeat(64),
      },
    ]);
    const dispatch = createDispatchMutationFn(repo, {
      loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
    });

    const result = await dispatch({
      conversationId: "conv-1",
      live: live(),
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });
    expect(result.outcome).toBe("handoff");
  });

  it("returns recoverable validation feedback when the envelope reports business validation failure", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: {
        structuredContent: {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "NIK tidak valid" },
        },
      },
      retryable: false,
    });
    const repo = repoWithLocked([
      {
        attachmentId: "att-1",
        fieldKey: "ktp",
        lockedChecksum: "a".repeat(64),
        checksum: "a".repeat(64),
      },
    ]);
    const dispatch = createDispatchMutationFn(repo, {
      loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
    });

    const result = await dispatch({
      conversationId: "conv-1",
      live: live(),
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });
    expect(result.outcome).toBe("validation_failed");
    expect(result.message).toContain("NIK tidak valid");
  });

  it("keeps an unclassified MCP failure on the handoff path", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: false, error: "Sistem sedang tidak tersedia" } },
      retryable: false,
    });
    const repo = repoWithLocked([
      {
        attachmentId: "att-1",
        fieldKey: "ktp",
        lockedChecksum: "a".repeat(64),
        checksum: "a".repeat(64),
      },
    ]);
    const dispatch = createDispatchMutationFn(repo, {
      loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
    });

    const result = await dispatch({
      conversationId: "conv-1",
      live: live(),
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });

    expect(result.outcome).toBe("handoff");
  });

  it("throws DOCUMENT_REVIEW_NOT_LOCKED when no locked rows exist", async () => {
    const repo = repoWithLocked([]);
    const dispatch = createDispatchMutationFn(repo);

    await expect(
      dispatch({
        conversationId: "conv-1",
        live: live(),
        operation: "ppid_submit_request",
        arguments: { nik: "3201234567890001" },
        confirmationId: "conf-1",
        reviewVersion: 1,
      }),
    ).rejects.toThrow("DOCUMENT_REVIEW_NOT_LOCKED");
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it("dispatches a mutation without documents when no document policy exists", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: true, ticket_number: "K-123" } },
      retryable: false,
    });
    const repo = repoWithLocked([]);
    const dispatch = createDispatchMutationFn(repo);

    const result = await dispatch({
      conversationId: "conv-1",
      live: liveWithoutDocumentPolicy(),
      operation: "ppid/ppid.create_objection",
      arguments: { nomor_permohonan: "005/PPID/VIII/2026" },
      confirmationId: "conf-1",
      reviewVersion: 0,
    });

    expect(result).toEqual({
      outcome: "submitted",
      ticketNumber: "K-123",
      message: "Pengajuan berhasil dikirim ke sistem instansi. Nomor tiket: K-123.",
    });
    expect(mockedCall).toHaveBeenCalledWith(
      expect.objectContaining({
        qualifiedName: "ppid/ppid.create_objection",
        input: {
          nomor_permohonan: "005/PPID/VIII/2026",
          idempotency_key: "conf-1",
        },
      }),
    );
  });

  it("maps prepared attachments into a schema-discovered institution document array", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: true, data: { ticket_number: "DUK-123" } } },
      retryable: false,
    });
    const repo = repoWithLocked([
      {
        attachmentId: "att-1",
        fieldKey: "birth_statement",
        lockedChecksum: "a".repeat(64),
        checksum: "a".repeat(64),
      },
    ]);
    const dispatch = createDispatchMutationFn(repo, {
      loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
    });

    const result = await dispatch({
      conversationId: "conv-1",
      live: institutionLive(),
      operation: "dukcapil/dukcapil.submit_birth_certificate",
      arguments: { payload: { full_name: "Sari" } },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });

    expect(result).toMatchObject({ outcome: "submitted", ticketNumber: "DUK-123" });
    expect(mockedCall).toHaveBeenCalledWith(
      expect.objectContaining({
        qualifiedName: "dukcapil/dukcapil.submit_birth_certificate",
        input: {
          payload: { full_name: "Sari" },
          documents: [
            {
              field_key: "birth_statement",
              filename: "doc.pdf",
              mime_type: "application/pdf",
              size_bytes: 2,
              data: "AQI=",
              sha256: "a".repeat(64),
            },
          ],
          idempotency_key: "conf-1",
        },
      }),
    );
    expect(
      (mockedCall.mock.calls[0]?.[0].input as Record<string, unknown>).birth_statement,
    ).toBeUndefined();
  });

  it("hands off when MCP success has no usable ticket number", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: true, data: {} } },
      retryable: false,
    });

    const dispatch = createDispatchMutationFn(
      repoWithLocked([
        {
          attachmentId: "att-1",
          fieldKey: "ktp",
          lockedChecksum: "a".repeat(64),
          checksum: "a".repeat(64),
        },
      ]),
      {
        loadAttachmentDocuments: loadAttachmentDocumentsOverride([
          { bytes: new Uint8Array([1, 2]) },
        ]),
      },
    );

    const result = await dispatch({
      conversationId: "conv-1",
      live: live(),
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
      confirmationId: "conf-1",
      reviewVersion: 1,
    });

    expect(result.outcome).toBe("handoff");
    expect(result.message).not.toContain("Nomor tiket:");
  });
});
