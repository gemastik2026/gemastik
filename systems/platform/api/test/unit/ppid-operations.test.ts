import { describe, expect, it, vi } from "vitest";
import {
  PpidOperationsService,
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
  const query = vi.fn(async () => []);
  const service = new PpidOperationsService(
    { query } as never,
    {} as never,
    {
      getOrThrow: () => ({
        GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 1).toString("base64"),
      }),
    } as never,
  );
  return { service, query };
}

const connection = {
  id: "d0000000-0000-4000-8000-000000000001",
  name: "PPID",
  tools: [],
  readOnlyTools: [],
  secret: {} as never,
} satisfies AgentMcpConnection;

describe("PpidOperationsService", () => {
  it("sends one idempotency key and reports the confirmed ticket number", async () => {
    const { service } = createService();
    const call = vi.fn(async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            success: true,
            data: { status: "submitted", ticket_number: "PPID-001" },
          }),
        },
      ],
    }));

    const result = await service.dispatch({
      operation,
      connection,
      call,
      reconcile: vi.fn(async () => ({})),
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
    const call = vi.fn(async () => {
      throw new Error("socket closed");
    });
    const reconcile = vi.fn(async () => ({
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
    }));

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
      call: vi.fn(async () => ({})),
      reconcile: vi.fn(async () => ({})),
    });

    expect(result.status).toBe("unknown");
    expect(result.ticketNumber).toBeUndefined();
  });
});
