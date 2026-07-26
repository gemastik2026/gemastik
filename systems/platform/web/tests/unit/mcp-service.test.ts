import { describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
  from: vi.fn(),
  claimMutation: vi.fn(),
}));

const agentId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000002";
const skillId = "00000000-0000-4000-8000-000000000004";
const toolId = "00000000-0000-4000-8000-000000000005";

let referenceAdapter = false;

function toolRow() {
  return {
    id: toolId,
    name: "published-tool",
    input_schema: referenceAdapter
      ? { type: "object", additionalProperties: false, required: ["idempotencyKey"], properties: { idempotencyKey: { type: "string" } } }
      : { type: "object", additionalProperties: false },
    is_active: true,
    institution_id: institutionId,
    connection_id: "00000000-0000-4000-8000-000000000006",
    mcp_connections: {
      id: "00000000-0000-4000-8000-000000000006",
      institution_id: institutionId,
      endpoint: "https://mcp.example.test/mcp",
      reference_adapter: referenceAdapter,
      auth_type: "none",
      encrypted_credential: null,
      credential_iv: null,
      credential_tag: null,
    },
  };
}

function result(table: string) {
  if (table === "institution_members") return { data: { user_id: agentId, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null };
  if (table === "skills") return { data: { publication_status: "published" }, error: null };
  if (table === "mcp_tools") return { data: toolRow(), error: null };
  throw new Error(`Unexpected table ${table}`);
}

function query(table: string) {
  const builder = {
    select: vi.fn(), eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(async () => result(table));
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: fixtures.from,
    rest: { marker: "real-client-method-shape" },
    rpc(this: { rest?: unknown }, name: string, args: Record<string, unknown>) {
      if (!this?.rest) throw new TypeError("Supabase rpc lost its client binding");
      return fixtures.claimMutation(name, args);
    },
  }),
}));

vi.mock("@/lib/mcp/gateway", () => ({
  callMcpTool: fixtures.callMcpTool,
  checkMcpConnection: vi.fn(),
  discoverTools: vi.fn(),
}));

import { callWorkspaceTool, testTool } from "@/lib/mcp/service";

describe("callWorkspaceTool", () => {
  beforeEach(() => {
    referenceAdapter = false;
    fixtures.from.mockReset().mockImplementation(query);
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", retryable: false });
  });

  it("calls tool when skill and tool are active", async () => {
    await expect(callWorkspaceTool({ institutionId, agentId, skillId, toolName: "published-tool", input: {}, confirmed: false }))
      .resolves.toMatchObject({ status: "success" });
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(expect.objectContaining({ id: toolRow().connection_id }), "published-tool", {}, false, undefined);
  });

  it("rejects when tool is not found", async () => {
    function noToolResult(table: string) {
  if (table === "skills") return { data: { publication_status: "published" }, error: null };
      if (table === "mcp_tools") return { data: null, error: null };
      throw new Error(`Unexpected table ${table}`);
    }
    fixtures.from.mockReset().mockImplementation((table: string) => {
      const b = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn() };
      b.select.mockReturnValue(b); b.eq.mockReturnValue(b); b.in.mockReturnValue(b);
      b.maybeSingle.mockImplementation(async () => noToolResult(table));
      return b;
    });

    await expect(callWorkspaceTool({ institutionId, agentId, skillId, toolName: "nonexistent-tool", input: {}, confirmed: false }))
      .rejects.toThrow("TOOL_NOT_OFFERED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });
});

describe("testTool", () => {
  beforeEach(() => {
    referenceAdapter = false;
    fixtures.from.mockReset().mockImplementation(query);
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", retryable: false });
  });

  it("calls tool directly with given input and idempotency key", async () => {
    const idempotencyKey = "00000000-0000-4000-8000-000000000007";
    await expect(testTool({ actorId: agentId, institutionId, toolId, input: {}, idempotencyKey }))
      .resolves.toMatchObject({ status: "success" });
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(expect.objectContaining({ id: toolRow().connection_id }), "published-tool", {}, false, idempotencyKey);
  });

  it("rejects when tool is not found", async () => {
    function noToolResult(table: string) {
      if (table === "institution_members") return { data: { user_id: agentId, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null };
      if (table === "mcp_tools") return { data: null, error: null };
      throw new Error(`Unexpected table ${table}`);
    }
    fixtures.from.mockReset().mockImplementation((table: string) => {
      const b = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn() };
      b.select.mockReturnValue(b); b.eq.mockReturnValue(b); b.in.mockReturnValue(b);
      b.maybeSingle.mockImplementation(async () => noToolResult(table));
      return b;
    });

    await expect(testTool({ actorId: agentId, institutionId, toolId, input: {} }))
      .rejects.toThrow("MCP tool tidak ditemukan.");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });
});
