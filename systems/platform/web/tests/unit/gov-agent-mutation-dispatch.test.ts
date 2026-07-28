import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mcp/service", () => ({
  callRuntimeMcpToolForServerParsing: vi.fn(),
}));

import { dispatchMutation } from "@/lib/gov-agent/mutation-dispatch";
import { callRuntimeMcpToolForServerParsing } from "@/lib/mcp/service";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

const mockedCall = vi.mocked(callRuntimeMcpToolForServerParsing);

beforeEach(() => {
  mockedCall.mockClear();
});

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1", agentId: "a1", agentLockVersion: 1,
    name: "Agen", description: "", instructions: "", fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [
      {
        operation: "ppid_submit_request",
        documentFields: [
          {
            fieldKey: "ktp", label: "KTP", required: true, minFiles: 1, maxFiles: 2,
            allowedMimeTypes: ["application/pdf"], maxBytesPerFile: 5_000_000,
            maxTotalBytes: 10_000_000, uploadMode: "direct", adapterPolicyRef: null,
          },
        ],
      },
    ],
    skills: [],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "c1",
        name: "Submit", runtimeName: "ppid_submit_request", description: "",
        inputSchema: { type: "object", properties: { nik: { type: "string" }, idempotency_key: { type: "string" } } },
        mutation: true, requiresConfirmation: true, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
  };
}

const ATTACHMENT = {
  id: "att-1", state: "ready" as const, displayName: "ktp.pdf",
  detectedMime: "application/pdf", byteSize: 1000, checksum: "a".repeat(64),
};

describe("dispatchMutation", () => {
  it("injects the confirmationId as idempotency key and parses the structured envelope", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: true, ticket_number: "T-123" } },
      retryable: false,
    });
    const result = await dispatchMutation(
      {
        conversationId: "conv-1",
        live: live(),
        operation: "ppid_submit_request",
        arguments: { nik: "3201234567890001" },
        confirmationId: "conf-1",
        linkedFormAttachments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      },
      {
        loadAttachmentDocuments: async () => [{ ...ATTACHMENT, bytes: new Uint8Array([1, 2]) }],
      },
    );
    expect(result.outcome).toBe("submitted");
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
    const result = await dispatchMutation(
      {
        conversationId: "conv-1", live: live(), operation: "ppid_submit_request",
        arguments: { nik: "3201234567890001" }, confirmationId: "conf-1",
        linkedFormAttachments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      },
      { loadAttachmentDocuments: async () => [] },
    );
    expect(result.outcome).toBe("handoff");
  });

  it("returns handoff outcome when the envelope reports failure", async () => {
    mockedCall.mockResolvedValue({
      status: "success",
      result: { structuredContent: { success: false, error: "NIK tidak valid" } },
      retryable: false,
    });
    const result = await dispatchMutation(
      {
        conversationId: "conv-1", live: live(), operation: "ppid_submit_request",
        arguments: { nik: "3201234567890001" }, confirmationId: "conf-1",
        linkedFormAttachments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      },
      { loadAttachmentDocuments: async () => [] },
    );
    expect(result.outcome).toBe("handoff");
  });

  it("throws DOCUMENT_POLICY_UNMET when a required document is missing", async () => {
    await expect(
      dispatchMutation(
        {
          conversationId: "conv-1", live: live(), operation: "ppid_submit_request",
          arguments: { nik: "3201234567890001" }, confirmationId: "conf-1",
          linkedFormAttachments: [],
        },
        { loadAttachmentDocuments: async () => [] },
      ),
    ).rejects.toThrow("DOCUMENT_POLICY_UNMET");
    expect(mockedCall).not.toHaveBeenCalled();
  });
});
