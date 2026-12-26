import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@modelcontextprotocol/client", () => ({
  Client: class {
    connect = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    ping = vi.fn().mockRejectedValue(new Error("remote MCP unavailable"));
    callTool() {
      return Promise.reject(new Error("callTool not configured"));
    }
  },
  StreamableHTTPClientTransport: vi.fn(),
  ProtocolError: class ProtocolError extends Error {
    code: number;
    constructor(code: number, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock("@/lib/mcp/endpoint-policy", () => ({
  prepareMcpEndpoint: vi.fn().mockResolvedValue({
    endpoint: new URL("https://mcp.example.test/mcp"),
    fetch: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }),
  mcpEndpointOptions: vi.fn().mockReturnValue({}),
}));

import { callMcpTool } from "@/lib/mcp/gateway";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("MCP gateway resilience", () => {
  it("reports unhealthy from a remote MCP failure without breaking /api/health", async () => {
    const { checkMcpConnection } = await import("@/lib/mcp/gateway");
    const before = Date.now();
    const health = await checkMcpConnection({
      ownerScope: "institution" as const,
      id: "test",
      institutionId: "test",
      endpoint: "https://mcp.example.test/mcp",
      referenceAdapter: false,
      authType: "none",
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    });
    const after = Date.now();

    expect(health.status).toBe("unhealthy");
    expect(health.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const checkedAt = Date.parse(health.checkedAt);
    expect(Number.isNaN(checkedAt)).toBe(false);
    expect(checkedAt).toBeGreaterThanOrEqual(before);
    expect(checkedAt).toBeLessThanOrEqual(after);
  });

  it("returns mutation after dispatch as unknown and non-retryable", async () => {
    const { Client } = await import("@modelcontextprotocol/client");
    const callTool = vi.spyOn(Client.prototype, "callTool").mockRejectedValue(new Error("timeout"));

    const result = await callMcpTool(
      {
        ownerScope: "institution" as const,
        id: "test",
        institutionId: "test",
        endpoint: "https://mcp.example.test/mcp",
        referenceAdapter: false,
        authType: "none",
        encryptedCredential: null,
        credentialIv: null,
        credentialTag: null,
      },
      "create",
      {},
      true,
      "test-idem-key",
    );

    expect(callTool).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: "unknown",
      retryable: false,
    });
    expect(result).toHaveProperty("verificationHint");
  });
});
