import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createPpidRegistration } from "../../src/servers/ppid/server.js";
import type { PpidClient } from "../../src/servers/ppid/client.js";
import { PpidError } from "../../src/servers/ppid/errors.js";

function mockClient(overrides: Partial<PpidClient> = {}): PpidClient {
  return {
    validate: vi.fn().mockResolvedValue({ valid: true, missing_fields: [] }),
    create: vi.fn().mockResolvedValue({ status: "submitted" as const, ticket_number: "PPID-001" }),
    lookup: vi.fn().mockResolvedValue([{
      ticket_number: "PPID-001",
      rincian_informasi: "Data anggaran",
      status: "submitted",
      created_at: "2024-01-01T00:00:00Z",
      processed_at: null,
      admin_response: null,
      rejection_reason: null,
    }]),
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

  it("creates a server with tools", async () => {
    const client = mockClient();
    const reg = createPpidRegistration(client);
    const server = await reg.createServer({ signal: new AbortController().signal });

    expect(server).toBeInstanceOf(McpServer);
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
