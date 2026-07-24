import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createPpidRegistration } from "../../src/servers/ppid/server.js";
import type { PpidClient } from "../../src/servers/ppid/client.js";
import { PpidError } from "../../src/servers/ppid/errors.js";

function mockClient(overrides: Partial<PpidClient> = {}): PpidClient {
  return {
    validate: vi.fn().mockResolvedValue({ valid: true, missing_fields: [] }),
    create: vi.fn().mockResolvedValue({ status: "submitted" as const, ticket_number: "PPID-001" }),
    createObjection: vi.fn().mockResolvedValue({ status: "submitted" as const, ticket_number: "001/KBR/VII/2026" }),
    lookup: vi.fn().mockResolvedValue([{
      record_type: "information_request",
      ticket_number: "PPID-001",
      parent_ticket_number: null,
      rincian_informasi: "Data anggaran",
      objection_type: null,
      objection_reason: null,
      status: "submitted",
      created_at: "2024-01-01T00:00:00Z",
      processed_at: null,
      admin_response: null,
      rejection_reason: null,
    }]),
    searchPublicInformation: vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
      years: [],
    }),
    getServiceStatistics: vi.fn().mockResolvedValue({
      information_requests: { total: 0, pending: 0, approved: 0, rejected: 0 },
      objections: { total: 0, pending: 0, responded: 0 },
    }),
    reconcile: vi.fn().mockResolvedValue([]),
    ready: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as PpidClient;
}

describe("createPpidRegistration", () => {
  it("returns registration with slug 'ppid'", () => {
    const client = mockClient();
    const reg = createPpidRegistration(client);
    expect(reg.slug).toBe("ppid");
  });

  it("creates a server with all platform PPID tools", async () => {
    const client = mockClient();
    const reg = createPpidRegistration(client);
    const server = await reg.createServer({ signal: new AbortController().signal });

    expect(server).toBeInstanceOf(McpServer);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const tools = await mcpClient.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        "ppid.create_information_request",
        "ppid.create_objection",
        "ppid.get_service_statistics",
        "ppid.lookup_status",
        "ppid.reconcile_information_request",
        "ppid.search_public_information",
        "ppid.validate_information_request",
      ]);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});

describe("PpidError", () => {
  it("constructs with code, message, and retryable flag", () => {
    const err = new PpidError("INVALID_INPUT", "Bad request", false);
    expect(err.code).toBe("INVALID_INPUT");
    expect(err.message).toBe("Bad request");
    expect(err.retryable).toBe(false);
    expect(err.name).toBe("PpidError");
  });

  it("constructs retryable errors", () => {
    const err = new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    expect(err.retryable).toBe(true);
  });
});

describe("error mapping", () => {
  it("maps AUTHENTICATION_FAILED", () => {
    const err = new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    const envelope = { success: false as const, error: { code: err.code, message: err.message, retryable: err.retryable } };
    expect(envelope.success).toBe(false);
    expect(envelope.error.code).toBe("AUTHENTICATION_FAILED");
  });

  it("maps RATE_LIMITED", () => {
    const err = new PpidError("RATE_LIMITED", "Rate limited", true);
    expect(err.retryable).toBe(true);
    expect(err.code).toBe("RATE_LIMITED");
  });

  it("maps TEMPORARY_FAILURE", () => {
    const err = new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    expect(err.retryable).toBe(true);
    expect(err.code).toBe("TEMPORARY_FAILURE");
  });

  it("maps IDEMPOTENCY_CONFLICT", () => {
    const err = new PpidError("IDEMPOTENCY_CONFLICT", "Conflict", false);
    expect(err.retryable).toBe(false);
  });

  it("maps NOT_FOUND", () => {
    const err = new PpidError("NOT_FOUND", "Not found", false);
    expect(err.retryable).toBe(false);
  });

  it("maps MUTATION_RESULT_UNKNOWN", () => {
    const err = new PpidError("MUTATION_RESULT_UNKNOWN", "Timeout", false);
    expect(err.code).toBe("MUTATION_RESULT_UNKNOWN");
  });
});
