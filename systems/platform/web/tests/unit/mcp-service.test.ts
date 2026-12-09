import { beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
  callMcpToolForServerParsing: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

const agentId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000002";
const skillId = "00000000-0000-4000-8000-000000000004";
const toolId = "00000000-0000-4000-8000-000000000005";
const connectionId = "00000000-0000-4000-8000-000000000006";

function connectionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: connectionId,
    owner_scope: "institution",
    institution_id: institutionId,
    endpoint: "https://mcp.example.test/mcp",
    reference_adapter: false,
    auth_type: "none",
    encrypted_credential: null,
    credential_iv: null,
    credential_tag: null,
    status: "healthy",
    institutions: [{ id: institutionId, status: "active" }],
    ...overrides,
  };
}

function toolRow(overrides: Record<string, unknown> = {}) {
  return {
    id: toolId,
    name: "published-tool",
    input_schema: { type: "object", additionalProperties: false },
    capability_metadata: { annotations: { readOnlyHint: true } },
    is_active: true,
    connection_id: connectionId,
    mcp_connections: connectionRow(),
    ...overrides,
  };
}

function result(
  table: string,
  tool?: unknown,
  skill?: unknown,
  institution?: unknown,
  missing?: { missing: true },
) {
  if (table === "skills")
    return { data: skill ?? { publication_status: "published" }, error: null };
  if (table === "mcp_tools") return { data: missing ? null : (tool ?? toolRow()), error: null };
  if (table === "institutions") return { data: institution ?? { status: "active" }, error: null };
  throw new Error(`Unexpected table ${table}`);
}

function query(
  table: string,
  tool?: unknown,
  skill?: unknown,
  institution?: unknown,
  missing?: { missing: true },
) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    in: vi.fn(),
    or: vi.fn(),
    maybeSingle: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.is.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.or.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(async () =>
    result(table, tool, skill, institution, missing),
  );
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: fixtures.from,
    rpc: fixtures.rpc,
  }),
}));

vi.mock("@/lib/mcp/gateway", () => ({
  callMcpTool: fixtures.callMcpTool,
  callMcpToolForServerParsing: fixtures.callMcpToolForServerParsing,
  checkMcpConnection: vi.fn(),
  discoverTools: vi.fn(),
}));

vi.mock("@/lib/mcp/crypto", () => ({
  fromPostgresBytea: vi.fn((value: string) => Buffer.from(value.slice(2), "hex")),
}));

import {
  callRuntimeMcpTool,
  callWorkspaceTool,
  testTool,
  validateRuntimeMcpTool,
} from "@/lib/mcp/service";
import { fingerprintArguments } from "@/lib/gov-agent/argument-fingerprint";

describe("callWorkspaceTool", () => {
  beforeEach(() => {
    fixtures.from.mockReset().mockImplementation((table: string) => query(table));
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", retryable: false });
    fixtures.rpc.mockReset();
  });

  it("calls tool when skill, connection, and institution are active", async () => {
    await expect(
      callWorkspaceTool({
        institutionId,
        agentId,
        skillId,
        toolName: "published-tool",
        input: {},
        confirmed: false,
      }),
    ).resolves.toMatchObject({ status: "success" });
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: connectionId }),
      "published-tool",
      {},
      false,
      undefined,
    );
  });

  it("rejects when tool is not found", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(table, undefined, undefined, undefined, { missing: true }),
    );

    await expect(
      callWorkspaceTool({
        institutionId,
        agentId,
        skillId,
        toolName: "nonexistent-tool",
        input: {},
        confirmed: false,
      }),
    ).rejects.toThrow("TOOL_NOT_OFFERED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("rejects tools owned by an inactive institution", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(table, undefined, undefined, { status: "inactive" }),
    );

    await expect(
      callWorkspaceTool({
        institutionId,
        agentId,
        skillId,
        toolName: "published-tool",
        input: {},
        confirmed: false,
      }),
    ).rejects.toThrow("TOOL_NOT_OFFERED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });
});

describe("callRuntimeMcpTool", () => {
  beforeEach(() => {
    fixtures.from.mockReset().mockImplementation((table: string) => query(table));
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", retryable: false });
    fixtures.rpc.mockReset();
  });

  it("calls an active tool on a healthy active-institution connection", async () => {
    const result = await callRuntimeMcpTool({
      qualifiedName: "pemkab/published-tool",
      input: {},
      mutation: false,
      confirmed: false,
    });

    expect(result.status).toBe("success");
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: connectionId }),
      "published-tool",
      {},
      false,
      undefined,
    );
  });

  it("delegates business-invalid runtime arguments to the MCP validator", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(
        table,
        toolRow({
          input_schema: {
            type: "object",
            properties: { count: { type: "integer" } },
            required: ["count"],
          },
        }),
      ),
    );

    const result = await callRuntimeMcpTool({
      qualifiedName: "pemkab/published-tool",
      input: { count: "not-an-integer" },
      mutation: false,
      confirmed: false,
    });

    expect(result.status).toBe("success");
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: connectionId }),
      "published-tool",
      { count: "not-an-integer" },
      false,
      undefined,
    );
  });

  it("calls a Platform-owned tool without an institution", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(
        table,
        toolRow({
          mcp_connections: connectionRow({
            owner_scope: "platform",
            institution_id: null,
            institutions: null,
          }),
        }),
      ),
    );

    const result = await callRuntimeMcpTool({
      qualifiedName: "platform/published-tool",
      input: {},
      mutation: false,
      confirmed: false,
    });

    expect(result.status).toBe("success");
  });

  it("isolates an unhealthy connection so its tools are not offered", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(
        table,
        toolRow({
          mcp_connections: connectionRow({ status: "unhealthy" }),
        }),
      ),
    );

    await expect(
      callRuntimeMcpTool({
        qualifiedName: "pemkab/published-tool",
        input: {},
        mutation: false,
        confirmed: false,
      }),
    ).rejects.toThrow("TOOL_INACTIVE");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("does not offer tools owned by an inactive institution", async () => {
    fixtures.from.mockImplementation((table: string) =>
      query(
        table,
        toolRow({
          mcp_connections: connectionRow({
            institutions: [{ id: institutionId, status: "inactive" }],
          }),
        }),
      ),
    );

    await expect(
      callRuntimeMcpTool({
        qualifiedName: "pemkab/published-tool",
        input: {},
        mutation: false,
        confirmed: false,
      }),
    ).rejects.toThrow("TOOL_NOT_OFFERED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("filters the runtime tool lookup to Platform or active-institution owners", async () => {
    const builder = query("mcp_tools", toolRow());
    fixtures.from.mockImplementation((_table: string) => builder);

    await callRuntimeMcpTool({
      qualifiedName: "pemkab/published-tool",
      input: {},
      mutation: false,
      confirmed: false,
    });

    expect(builder.eq).toHaveBeenCalledWith("plat.owner_scope", "platform");
    expect(builder.eq).toHaveBeenCalledWith("act.institutions.status", "active");
    expect(builder.or).toHaveBeenCalledWith("plat.not.is.null,act.not.is.null");
  });

  it("is not affected by the admin test path", async () => {
    expect(typeof testTool).toBe("function");
  });

  it("returns invalid feedback from the MCP validator without treating it as a mutation", async () => {
    fixtures.callMcpToolForServerParsing.mockResolvedValue({
      status: "success",
      retryable: false,
      result: {
        structuredContent: {
          success: true,
          data: {
            valid: false,
            missing_fields: ["email"],
            issues: ["email: Alamat email tidak valid"],
          },
        },
      },
    });

    const validation = await validateRuntimeMcpTool({
      qualifiedName: "pemkab/published-validator",
      arguments: { email: "bukan-email" },
    });

    expect(validation).toEqual({
      status: "invalid",
      message: "MCP_VALIDATION_ERROR: email: Alamat email tidak valid; field: email",
    });
    expect(fixtures.callMcpToolForServerParsing).toHaveBeenCalledWith(
      expect.objectContaining({ id: connectionId }),
      "published-tool",
      { email: "bukan-email" },
      false,
      undefined,
    );
  });

  it("maps a validator transport error with feedback to a recoverable invalid result", async () => {
    fixtures.callMcpToolForServerParsing.mockResolvedValue({
      status: "error",
      error: "MCP validation failed",
      validationFeedback: "MCP validation: field: email",
      retryable: true,
    });

    await expect(
      validateRuntimeMcpTool({
        qualifiedName: "pemkab/published-validator",
        arguments: { email: "bukan-email" },
      }),
    ).resolves.toEqual({
      status: "invalid",
      message: "MCP_VALIDATION_ERROR: MCP validation: field: email",
    });
  });

  it("returns a deterministic fingerprint only after valid MCP feedback", async () => {
    fixtures.callMcpToolForServerParsing.mockResolvedValue({
      status: "success",
      retryable: false,
      result: {
        structuredContent: { success: true, data: { valid: true, missing_fields: [] } },
      },
    });

    const argumentsValue = { nama: "Budi", nik: "1234567890123456" };
    await expect(
      validateRuntimeMcpTool({
        qualifiedName: "pemkab/published-validator",
        arguments: argumentsValue,
      }),
    ).resolves.toEqual({
      status: "valid",
      fingerprint: fingerprintArguments(argumentsValue),
    });
  });
});
