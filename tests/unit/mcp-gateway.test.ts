import { describe, expect, it, vi } from "vitest";

const connect = vi.fn();

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    connect = connect;
    close = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {},
}));

vi.mock("@/lib/mcp/endpoint-policy", () => ({
  prepareMcpEndpoint: vi.fn().mockResolvedValue({
    endpoint: new URL("https://mcp.example.test/mcp"),
    fetch: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { callMcpTool, discoverTools } from "@/lib/mcp/gateway";

describe("callMcpTool", () => {
  it("does not expose sensitive SDK error details in a non-mutation result", async () => {
    connect.mockRejectedValueOnce(new Error("upstream failed: authorization=Bearer credential-value password=hunter2 token=abc123"));

    const result = await callMcpTool({
      id: "connection-1",
      institutionId: "institution-1",
      endpoint: "https://mcp.example.test/mcp",
      referenceAdapter: false,
      authType: "none",
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    }, "lookup", {}, false);

    expect(result).toMatchObject({
      status: "error",
      error: "MCP request failed",
      retryable: true,
    });
  });

  it("does not expose sensitive SDK error details from discovery", async () => {
    connect.mockResolvedValueOnce(undefined);
    const listTools = vi.fn().mockRejectedValueOnce(new Error("upstream body: authorization=Bearer credential-value password=hunter2 token=abc123 raw-payload"));
    vi.mocked((await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype).listTools = listTools;

    await expect(discoverTools({
      id: "connection-1",
      institutionId: "institution-1",
      endpoint: "https://mcp.example.test/mcp",
      referenceAdapter: false,
      authType: "none",
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    })).rejects.toThrow("MCP discovery failed");
  });

  it("surfaces a protocol rejection as a definite sanitized mutation failure", async () => {
    connect.mockResolvedValueOnce(undefined);
    const callTool = vi.fn().mockResolvedValueOnce({ isError: true, content: [{ type: "text", text: "IDEMPOTENCY_CONFLICT secret-payload" }] });
    vi.mocked((await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype).callTool = callTool;

    const result = await callMcpTool({
      id: "connection-1", institutionId: "institution-1", endpoint: "https://mcp.example.test/mcp",
      referenceAdapter: true, authType: "none", encryptedCredential: null, credentialIv: null, credentialTag: null,
    }, "create_test_application", {}, true, "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a");

    expect(result).toEqual({ status: "error", error: "MCP tool rejected the request", retryable: false });
  });
});
