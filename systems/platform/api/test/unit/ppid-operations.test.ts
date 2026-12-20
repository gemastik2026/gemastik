import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import {
  PpidOperationsService,
  normalizeValidation,
  type AgentOperationRow,
  type PpidDraft,
} from "../../src/conversations/agent/ppid-operations.service";
import type { AgentMcpConnection } from "../../src/conversations/agent/agent-mcp";

const IDEMPOTENCY_KEY = "80000000-0000-4000-8000-000000000001";

const draft: PpidDraft = {
  nama_lengkap: "Siti",
  nik: "3500000000000001",
  alamat: "Bojonegoro",
  pekerjaan: "Petani",
  no_telpon: "08123456789",
  email: "siti@example.test",
  rincian_informasi: "Rincian",
  tujuan_penggunaan: "Tujuan",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};

const operation: AgentOperationRow = {
  id: "90000000-0000-4000-8000-000000000001",
  conversation_id: "a0000000-0000-4000-8000-000000000001",
  operation: "ppid.create_information_request",
  review_version: 1,
  payload: draft,
  attachments: [],
  state: "awaiting_confirmation",
  validation: { valid: true },
  validation_fingerprint: "a".repeat(64),
  review_checksum: "a".repeat(64),
  consent_id: "b0000000-0000-4000-8000-000000000001",
  consent_accepted_at: new Date(),
  confirmation_id: "c0000000-0000-4000-8000-000000000001",
  idempotency_key: IDEMPOTENCY_KEY,
  dispatch_attempted_at: null,
  confirmed_at: new Date(),
  result: null,
  safe_failure_code: null,
};

function createService() {
  const query = vi.fn(() => Promise.resolve([]));
  const service = instantiate(PpidOperationsService, [
    { query },
    {},
    {
      getOrThrow: () => ({
        GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 1).toString("base64"),
      }),
    },
  ]);
  return { service, query };
}

const connection = {
  id: "d0000000-0000-4000-8000-000000000001",
  name: "PPID",
  protocolRevision: "2025-11-25",
  capabilities: {},
  tools: [],
  readOnlyTools: [],
  transactionTools: [],
  skills: [],
  secret: {
    id: "d0000000-0000-4000-8000-000000000001",
    endpoint: "https://example.test/mcp",
    referenceAdapter: false,
    authType: "none",
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  },
} satisfies AgentMcpConnection;

describe("PpidOperationsService", () => {
  it("claims a confirmation exactly once from an UPDATE RETURNING result", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([[{ id: operation.id }], 1])
      .mockResolvedValueOnce([[], 0]);
    const service = instantiate(PpidOperationsService, [
      { query },
      {},
      {
        getOrThrow: () => ({
          GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 1).toString("base64"),
        }),
      },
    ]);
    await expect(service.confirm(operation.id)).resolves.toBe(true);
    await expect(service.confirm(operation.id)).resolves.toBe(false);
  });

  it("unwraps an MCP tool result before normalizing validation", () => {
    const validation = normalizeValidation({
      content: [{ type: "text", text: '{"success":true,"data":{"valid":true}}' }],
      structuredContent: {
        success: true,
        data: { valid: true, missing_fields: [], missing_documents: [], issues: [] },
      },
      isError: false,
    });
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);
  });

  it("reports an error envelope as a validation issue", () => {
    const validation = normalizeValidation({
      structuredContent: {
        success: false,
        error: { code: "INVALID_INPUT", message: "Draf belum lengkap" },
      },
    });
    expect(validation.valid).toBe(false);
    expect(validation.issues).toContain("Draf belum lengkap");
  });

  it("sends one idempotency key and reports the confirmed ticket number", async () => {
    const { service } = createService();
    const call = vi.fn(() =>
      Promise.resolve({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              success: true,
              data: { status: "submitted", ticket_number: "PPID-001" },
            }),
          },
        ],
      }),
    );

    const result = await service.dispatch({
      operation,
      connection,
      call,
      reconcile: vi.fn(() => Promise.resolve({})),
    });

    expect(result).toMatchObject({ status: "submitted", ticketNumber: "PPID-001" });
    expect(call).toHaveBeenCalledWith(
      connection,
      "ppid.create_information_request",
      expect.objectContaining({ idempotency_key: IDEMPOTENCY_KEY }),
    );
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("reconciles with the same key when the create response is lost", async () => {
    const { service } = createService();
    const call = vi.fn(() =>
      Promise.resolve().then(() => {
        throw new Error("socket closed");
      }),
    );
    const reconcile = vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          items: [
            {
              record_type: "information_request",
              ticket_number: "PPID-002",
              status: "submitted",
            },
          ],
        },
      }),
    );

    const result = await service.dispatch({
      operation,
      connection,
      call,
      reconcile,
    });

    expect(result).toMatchObject({ status: "submitted", ticketNumber: "PPID-002" });
    expect(reconcile).toHaveBeenCalledWith(connection, IDEMPOTENCY_KEY);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("never reports a ticket when both create and reconcile are unavailable", async () => {
    const { service } = createService();
    const result = await service.dispatch({
      operation,
      connection,
      call: vi.fn(() => Promise.resolve({})),
      reconcile: vi.fn(() => Promise.resolve({})),
    });

    expect(result.status).toBe("unknown");
    expect(result.ticketNumber).toBeUndefined();
  });

  it("maps a nested payload and chat documents for cross-institution tools", async () => {
    const { service } = createService();
    const call = vi.fn(() =>
      Promise.resolve({
        structuredContent: {
          success: true,
          data: { status: "submitted", ticket_number: "DUK-001" },
        },
      }),
    );

    const result = await service.dispatch({
      operation: {
        ...operation,
        operation: "dukcapil.submit_birth_certificate",
        payload: { payload: { child_name: "Ayu" } },
      },
      connection,
      call,
      reconcile: vi.fn(() => Promise.resolve({})),
      draftShape: "payload_documents",
    });

    expect(result).toMatchObject({ status: "submitted", ticketNumber: "DUK-001" });
    expect(call).toHaveBeenCalledWith(connection, "dukcapil.submit_birth_certificate", {
      payload: { child_name: "Ayu" },
      documents: [],
      idempotency_key: IDEMPOTENCY_KEY,
    });
  });
});
