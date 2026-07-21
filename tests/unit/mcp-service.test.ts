import { describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
  from: vi.fn(),
  claimMutation: vi.fn(),
}));

const agentId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000002";
const versionId = "00000000-0000-4000-8000-000000000003";
const skillId = "00000000-0000-4000-8000-000000000004";
const toolId = "00000000-0000-4000-8000-000000000005";

type State = { snapshotTools: Array<{ toolId: string; mutation: boolean; requiresConfirmation: boolean }>; draftMapping: unknown; referenceAdapter?: boolean };
let state: State;

function tool() {
  return {
    id: toolId,
    name: "published-tool",
    input_schema: state?.referenceAdapter
      ? { type: "object", additionalProperties: false, required: ["idempotencyKey"], properties: { idempotencyKey: { type: "string" } } }
      : { type: "object", additionalProperties: false },
    is_active: true,
    institution_id: institutionId,
    connection_id: "00000000-0000-4000-8000-000000000006",
    mcp_connections: {
      id: "00000000-0000-4000-8000-000000000006",
      institution_id: institutionId,
      endpoint: "https://mcp.example.test/mcp",
      reference_adapter: state?.referenceAdapter ?? false,
      auth_type: "none",
      encrypted_credential: null,
      credential_iv: null,
      credential_tag: null,
    },
  };
}

function result(table: string) {
  if (table === "institution_members") return { data: { user_id: agentId, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null };
  if (table === "agents") return { data: { id: agentId, status: "published", active_version_id: versionId }, error: null };
  if (table === "agent_versions") return { data: { snapshot: { skills: [{ id: skillId, active: true, tools: state.snapshotTools }] } }, error: null };
  if (table === "skill_mcp_tools") return { data: state.draftMapping, error: null };
  if (table === "mcp_tools") return { data: tool(), error: null };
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

import { callMappedTool, testTool } from "@/lib/mcp/service";

describe("callMappedTool", () => {
  const draftOnlyMapping = {
    is_mutation: false,
    requires_confirmation: false,
    skills: { id: skillId, agent_id: agentId, institution_id: institutionId, is_active: true },
    mcp_tools: tool(),
  };

  it("rejects a tool mapped only in a newer draft", async () => {
    state = { snapshotTools: [], draftMapping: draftOnlyMapping };
    fixtures.from.mockImplementation(query);
    fixtures.callMcpTool.mockResolvedValue({ status: "success", retryable: false });

    await expect(callMappedTool({ institutionId, agentId, skillId, toolName: "published-tool", input: {}, confirmed: false }))
      .rejects.toThrow("TOOL_NOT_MAPPED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("uses a mapping recorded in the active version snapshot", async () => {
    state = { snapshotTools: [{ toolId, mutation: false, requiresConfirmation: false }], draftMapping: null };
    fixtures.from.mockImplementation(query);
    fixtures.callMcpTool.mockResolvedValue({ status: "success", retryable: false });

    await expect(callMappedTool({ institutionId, agentId, skillId, toolName: "published-tool", input: {}, confirmed: false }))
      .resolves.toMatchObject({ status: "success" });
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(expect.objectContaining({ id: tool().connection_id }), "published-tool", {}, false, undefined);
  });

  it("keeps the Supabase client binding while claiming mutation idempotency", async () => {
    const idempotencyKey = "00000000-0000-4000-8000-000000000007";
    fixtures.callMcpTool.mockClear();
    fixtures.claimMutation.mockClear();
    state = { snapshotTools: [{ toolId, mutation: true, requiresConfirmation: true }], draftMapping: null };
    fixtures.from.mockImplementation(query);
    fixtures.claimMutation.mockResolvedValue({ data: true, error: null });
    fixtures.callMcpTool.mockResolvedValue({ status: "success", retryable: false });

    await expect(callMappedTool({ institutionId, agentId, skillId, toolName: "published-tool", input: {}, confirmed: true, idempotencyKey }))
      .resolves.toMatchObject({ status: "success" });
    expect(fixtures.claimMutation).toHaveBeenCalledWith("claim_mcp_mutation_idempotency", {
      target_institution_id: institutionId,
      target_tool_id: toolId,
      idempotency_key: idempotencyKey,
    });
    expect(fixtures.callMcpTool).toHaveBeenCalledTimes(1);
  });

  it("allows an explicit replay to reach only the isolated reference adapter", async () => {
    const idempotencyKey = "00000000-0000-4000-8000-000000000007";
    state = {
      snapshotTools: [], referenceAdapter: true,
      draftMapping: {
        is_mutation: true, requires_confirmation: true,
        skills: { id: skillId, agent_id: agentId, institution_id: institutionId, is_active: true },
        mcp_tools: tool(),
      },
    };
    (state.draftMapping as { mcp_tools: unknown }).mcp_tools = tool();
    fixtures.from.mockImplementation(query);
    fixtures.claimMutation.mockResolvedValue({ data: false, error: null });
    fixtures.callMcpTool.mockResolvedValue({ status: "success", result: { duplicate: true }, retryable: false });

    await expect(testTool({ actorId: agentId, institutionId, skillId, toolId, input: { idempotencyKey }, confirmed: true, idempotencyKey }))
      .resolves.toMatchObject({ status: "success", result: { duplicate: true } });
    expect(fixtures.callMcpTool).toHaveBeenCalledWith(expect.objectContaining({ referenceAdapter: true }), "published-tool", { idempotencyKey }, true, idempotencyKey);
  });
});
