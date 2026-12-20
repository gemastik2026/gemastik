import { describe, expect, it, vi } from "vitest";

const connect = vi.fn();

vi.mock("@modelcontextprotocol/client", () => ({
  Client: class {
    connect = connect;
    close = vi.fn().mockResolvedValue(undefined);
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

describe("MCP gateway resilience", () => {
  it("reports unhealthy from a remote MCP failure without breaking /api/health", async () => {
    const { checkMcpConnection } = await import("@/lib/mcp/gateway");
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
    expect(health.status).toBe("unhealthy");
    expect(health.checkedAt).toBeDefined();
  });

  it("returns mutation after dispatch as unknown and non-retryable", async () => {
    const callTool = vi.fn().mockRejectedValue(new Error("timeout"));
    vi.mocked(connect).mockResolvedValue(undefined);
    vi.mocked((await import("@modelcontextprotocol/client")).Client.prototype).callTool = callTool;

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

    expect(result).toMatchObject({
      status: "unknown",
      retryable: false,
    });
    expect(result).toHaveProperty("verificationHint");
  });
});
