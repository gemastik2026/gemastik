import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const fixtures = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
  rpc: vi.fn(),
}));

const actorId = "00000000-0000-4000-8000-000000000501";
const institutionId = "00000000-0000-4000-8000-000000000502";
const connectionId = "00000000-0000-4000-8000-000000000503";
const skillId = "00000000-0000-4000-8000-000000000504";
const toolId = "00000000-0000-4000-8000-000000000505";

let staleMappingExists = true;

function mappedTool() {
  return {
    id: toolId,
    name: "endpoint-a-tool",
    input_schema: { type: "object", additionalProperties: false },
    is_active: true,
    institution_id: institutionId,
    connection_id: connectionId,
    mcp_connections: {
      id: connectionId,
      institution_id: institutionId,
      endpoint: "https://endpoint-b.example.test/mcp",
      reference_adapter: false,
      auth_type: "none",
      encrypted_credential: null,
      credential_iv: null,
      credential_tag: null,
    },
  };
}

function terminal(table: string) {
  if (table === "institution_members") {
    return { data: { user_id: actorId, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null };
  }
  if (table === "mcp_connections") return { data: { id: connectionId }, error: null };
  if (table === "skill_mcp_tools") {
    return {
      data: staleMappingExists ? {
        is_mutation: false,
        requires_confirmation: false,
        skills: { id: skillId, agent_id: "00000000-0000-4000-8000-000000000506", institution_id: institutionId, is_active: true },
        mcp_tools: mappedTool(),
      } : null,
      error: null,
    };
  }
  throw new Error(`Unexpected table ${table}`);
}

function query(table: string) {
  const builder = { select: vi.fn(), eq: vi.fn(), update: vi.fn(), maybeSingle: vi.fn() };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.update.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(async () => terminal(table));
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: (table: string) => query(table), rpc: fixtures.rpc }),
}));
vi.mock("@/lib/mcp/endpoint-policy", () => ({
  validateMcpEndpoint: vi.fn(async (endpoint: string) => new URL(endpoint)),
  mcpEndpointOptions: vi.fn(() => ({})),
}));
vi.mock("@/lib/mcp/gateway", () => ({
  callMcpTool: fixtures.callMcpTool,
  checkMcpConnection: vi.fn(),
  discoverTools: vi.fn(),
}));

import { saveConnection, testTool } from "@/lib/mcp/service";

describe("MCP connection edit invalidation", () => {
  beforeEach(() => {
    staleMappingExists = true;
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", retryable: false });
    fixtures.rpc.mockReset().mockImplementation(async (name: string) => {
      if (name !== "update_mcp_connection") throw new Error(`Unexpected RPC ${name}`);
      staleMappingExists = false;
      return { data: connectionId, error: null };
    });
  });

  it("blocks a stale mapped tool after an endpoint-affecting edit", async () => {
    await saveConnection({
      actorId,
      institutionId,
      id: connectionId,
      name: "Endpoint B",
      endpoint: "https://endpoint-b.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    await expect(testTool({ actorId, institutionId, skillId, toolId, input: {}, confirmed: false }))
      .rejects.toThrow("TOOL_NOT_MAPPED");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("updates connection state and invalidates tools and mappings in one guarded transaction", () => {
    const sql = readFileSync(path.resolve("supabase/migrations/20260719123621_update_mcp_connection.sql"), "utf8").toLowerCase();
    expect(sql).toContain("create or replace function public.update_mcp_connection");
    expect(sql).toContain("security definer");
    expect(sql).toContain("for update");
    expect(sql).toContain("status = 'unknown'");
    expect(sql).toContain("last_checked_at = null");
    expect(sql).toContain("delete from public.skill_mcp_tools");
    expect(sql).toContain("update public.mcp_tools");
    expect(sql).toContain("set is_active = false");
    expect(sql).toContain("grant execute on function public.update_mcp_connection");
    expect(sql).toContain("to service_role");
  });

  it("replaces the broken text credential RPC with bytea parameters", () => {
    const sql = readFileSync(path.resolve("supabase/migrations/20260719124735_fix_update_mcp_connection_bytea.sql"), "utf8").toLowerCase();
    expect(sql).toContain("drop function if exists public.update_mcp_connection");
    expect(sql).toContain("new_encrypted_credential bytea");
    expect(sql).toContain("new_credential_iv bytea");
    expect(sql).toContain("new_credential_tag bytea");
    expect(sql).toContain("octet_length(new_encrypted_credential) > 0");
    expect(sql).toContain("nullif(new_encrypted_credential, '\\x'::bytea)");
  });
});
