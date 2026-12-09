import { describe, expect, it, vi } from "vitest";

const connect = vi.fn();
const close = vi.fn().mockResolvedValue(undefined);

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    connect = connect;
    close = close;
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: vi.fn(),
}));

vi.mock("@/lib/mcp/endpoint-policy", () => ({
  prepareMcpEndpoint: vi.fn().mockResolvedValue({
    endpoint: new URL("https://mcp.example.test/mcp"),
    fetch: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }),
  mcpEndpointOptions: vi.fn().mockReturnValue({}),
}));

import { callMcpTool, callMcpToolForServerParsing, discoverTools } from "@/lib/mcp/gateway";

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: "connection-1",
    ownerScope: "institution",
    institutionId: "institution-1",
    endpoint: "https://mcp.example.test/mcp",
    referenceAdapter: false,
    authType: "none" as const,
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
    ...overrides,
  };
}

describe("callMcpTool", () => {
  it("does not expose sensitive SDK error details in a non-mutation result", async () => {
    connect.mockRejectedValueOnce(
      new Error(
        "upstream failed: authorization=Bearer credential-value password=hunter2 token=abc123",
      ),
    );

    const result = await callMcpTool(connection(), "lookup", {}, false);

    expect(result).toMatchObject({
      status: "error",
      error: "MCP request failed",
      retryable: true,
    });
  });

  it("does not expose sensitive SDK error details from discovery", async () => {
    connect.mockResolvedValueOnce(undefined);
    const listTools = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "upstream body: authorization=Bearer credential-value password=hunter2 token=abc123 raw-payload",
        ),
      );
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).listTools = listTools;

    await expect(discoverTools(connection())).rejects.toThrow("MCP discovery failed");
  });

  it("keeps only validated attachment requirements from MCP metadata", async () => {
    connect.mockResolvedValueOnce(undefined);
    const listTools = vi.fn().mockResolvedValueOnce({
      tools: [
        {
          name: "ppid.create_information_request",
          description: "Create PPID request",
          inputSchema: {
            type: "object",
            properties: { ktp: { type: "object" } },
          },
          annotations: {
            readOnlyHint: false,
            "gov.gemastik/documentPolicy": {
              ignored_legacy_value: true,
            },
          },
          _meta: {
            "gov.gemastik/validationTool": "ppid.validate_information_request",
            "gov.gemastik/serviceCode": "information_request",
            "gov.gemastik/operationRole": "submission",
            "gov.gemastik/documentPolicy": {
              ktp: {
                required: true,
                format: ["PDF", "exe"],
                maxBytes: 5_242_880,
              },
              unsafe: {
                required: true,
                format: ["exe"],
                maxBytes: 999_999_999,
              },
            },
          },
        },
      ],
    });
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).listTools = listTools;

    const tools = await discoverTools(connection());

    expect(tools[0]?.capabilityMetadata).toMatchObject({
      validationTool: "ppid.validate_information_request",
      serviceCode: "information_request",
      operationRole: "submission",
      attachmentRequirements: {
        ktp: {
          required: true,
          format: ["pdf"],
          maxBytes: 5_242_880,
        },
      },
    });
    expect(JSON.stringify(tools)).not.toContain("unsafe");
  });

  it("surfaces a protocol rejection as a definite sanitized mutation failure", async () => {
    connect.mockResolvedValueOnce(undefined);
    const callTool = vi.fn().mockResolvedValueOnce({
      isError: true,
      content: [{ type: "text", text: "IDEMPOTENCY_CONFLICT secret-payload" }],
    });
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = callTool;

    const result = await callMcpTool(
      connection({ referenceAdapter: true }),
      "create_test_application",
      {},
      true,
      "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a",
    );

    expect(result).toEqual({
      status: "error",
      error: "MCP tool rejected the request",
      retryable: false,
    });
  });

  it("returns bounded validation feedback for a recoverable MCP rejection", async () => {
    connect.mockResolvedValueOnce(undefined);
    const callTool = vi.fn().mockResolvedValueOnce({
      isError: true,
      content: [
        {
          type: "text",
          text: "Validation error: cara_memperoleh must be one of melihat_membaca, mendengarkan, salinan",
        },
      ],
    });
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = callTool;

    const result = await callMcpToolForServerParsing(
      connection({ referenceAdapter: true }),
      "create_test_application",
      { cara_memperoleh: "membaca" },
      true,
      "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a",
    );

    expect(result).toMatchObject({
      status: "error",
      error: "MCP validation failed",
      validationFeedback:
        "Validation error: cara_memperoleh must be one of melihat_membaca, mendengarkan, salinan",
      retryable: true,
    });
  });

  it("extracts bounded field feedback from a structured MCP error", async () => {
    connect.mockResolvedValueOnce(undefined);
    const callTool = vi.fn().mockResolvedValueOnce({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            success: false,
            error: {
              code: "INVALID_INPUT",
              message: "Request input is invalid",
              details: {
                fields: ["email"],
                issues: ["email: Alamat email tidak valid"],
              },
            },
          }),
        },
      ],
    });
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = callTool;

    const result = await callMcpToolForServerParsing(
      connection(),
      "ppid.create_test_application",
      { email: "bukan-email" },
      true,
      "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a",
    );

    expect(result).toMatchObject({
      status: "error",
      error: "MCP validation failed",
      validationFeedback: "MCP validation: email: Alamat email tidak valid; field: email",
      retryable: true,
    });
  });

  it("keeps a structured response available only to a server-side parser", async () => {
    connect.mockResolvedValue(undefined);
    const rawResponse = {
      isError: false,
      content: [{ type: "text", text: "sensitive content" }],
      structuredContent: { ok: true, data: [{ nik: "1234567890123456", ticket_number: "PPID-1" }] },
    };
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = vi.fn().mockResolvedValue(rawResponse);

    const internal = await callMcpToolForServerParsing(
      connection(),
      "ppid.lookup_status",
      {},
      false,
    );
    const external = await callMcpTool(connection(), "ppid.lookup_status", {}, false);

    expect(internal.result).toEqual(rawResponse);
    expect(JSON.stringify(external)).not.toContain("1234567890123456");
    expect(JSON.stringify(external)).not.toContain("sensitive content");
  });

  it("returns a safe cancellation without dispatching when the signal is already aborted", async () => {
    connect.mockClear();
    close.mockClear();
    const controller = new AbortController();
    controller.abort();

    const result = await callMcpTool(
      connection(),
      "lookup",
      {},
      false,
      undefined,
      controller.signal,
    );

    expect(result).toEqual({ status: "error", error: "MCP request cancelled", retryable: true });
    expect(connect).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes the client and transport and returns a safe cancellation on mid-call abort", async () => {
    connect.mockClear();
    close.mockClear();
    const controller = new AbortController();
    const callTool = vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = callTool;

    const promise = callMcpTool(connection(), "lookup", {}, false, undefined, controller.signal);
    await vi.waitFor(() => {
      expect(callTool).toHaveBeenCalled();
    });
    controller.abort();

    const result = await promise;
    expect(result).toEqual({ status: "error", error: "MCP request cancelled", retryable: false });
    expect(close).toHaveBeenCalled();
  });

  it("does not expose the abort reason or credential in the cancellation result", async () => {
    const controller = new AbortController();
    connect.mockResolvedValueOnce(undefined);
    close.mockClear();
    const callTool = vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => {
            reject(
              new Error(
                "aborted by admin: Authorization=Bearer secret-credential endpoint=https://mcp.secret.internal",
              ),
            );
          });
        }),
    );
    vi.mocked(
      (await import("@modelcontextprotocol/sdk/client/index.js")).Client.prototype,
    ).callTool = callTool;

    const promise = callMcpTool(connection(), "lookup", {}, false, undefined, controller.signal);
    await vi.waitFor(() => {
      expect(callTool).toHaveBeenCalled();
    });
    controller.abort();

    const result = await promise;
    expect(JSON.stringify(result)).not.toContain("secret-credential");
    expect(JSON.stringify(result)).not.toContain("mcp.secret.internal");
    expect((result as { error?: string }).error).toBe("MCP request cancelled");
  });
});
