import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { VerifiedActor } from "@/lib/auth/types";
import { createInstitutionManagementContext } from "@/lib/resources/management-context";

const fixtures = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
}));

const actorId = "00000000-0000-4000-8000-000000000501";
const institutionId = "00000000-0000-4000-8000-000000000502";
const connectionId = "00000000-0000-4000-8000-000000000503";
const toolId = "00000000-0000-4000-8000-000000000505";

const membership = {
  institutionId,
  institutionSlug: "test-institution",
  institutionName: "Dinas Uji",
  institutionLogoUrl: "",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};
const actor: VerifiedActor = {
  id: actorId,
  email: "admin@example.test",
  displayName: "Admin Uji",
  globalRole: null,
  disabled: false,
  memberships: [membership],
};
const management = createInstitutionManagementContext({ actor, membership }, "test-institution");

let staleMappingExists = true;

function mappedTool() {
  return {
    id: toolId,
    name: "endpoint-a-tool",
    input_schema: { type: "object", additionalProperties: false },
    is_active: staleMappingExists,
    connection_id: connectionId,
    mcp_connections: {
      id: connectionId,
      owner_scope: "institution",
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

function query(table: string) {
  const builder = { select: vi.fn(), eq: vi.fn(), is: vi.fn(), maybeSingle: vi.fn() };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.is.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(async () => {
    if (table === "mcp_connections")
      return {
        data: {
          id: connectionId,
          owner_scope: "institution",
          institution_id: institutionId,
          endpoint: "https://endpoint-b.example.test/mcp",
          reference_adapter: false,
          auth_type: "none",
          encrypted_credential: null,
          credential_iv: null,
          credential_tag: null,
          status: "unknown",
        },
        error: null,
      };
    if (table === "mcp_tools") return { data: mappedTool(), error: null };
    return { data: null, error: null };
  });
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: fixtures.from, rpc: fixtures.rpc }),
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
    fixtures.from.mockReset().mockImplementation(query);
    fixtures.rpc.mockReset().mockImplementation(async (name: string) => {
      if (name === "update_mcp_connection") {
        staleMappingExists = false;
        return { data: connectionId, error: null };
      }
      return { data: null, error: null };
    });
  });

  it("blocks a stale mapped tool after an endpoint-affecting edit", async () => {
    await saveConnection({
      management,
      id: connectionId,
      name: "Endpoint B",
      endpoint: "https://endpoint-b.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    await expect(testTool({ management, toolId, input: {} })).rejects.toThrow("TOOL_INACTIVE");
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("updates connection state and invalidates tools and mappings in one guarded transaction", () => {
    const sql = readFileSync(
      path.resolve("supabase/migrations/20260725224000_remove_skill_mcp_tools.sql"),
      "utf8",
    ).toLowerCase();
    expect(sql).toContain("drop table if exists public.skill_mcp_tools");
    expect(sql).toContain("create or replace function public.update_mcp_connection");
    expect(sql).toContain("security definer");
    expect(sql).toContain("for update");
    expect(sql).toContain("status = 'unknown'");
    expect(sql).toContain("last_checked_at = null");
    expect(sql).toContain("update public.mcp_tools");
    expect(sql).toContain("set is_active = false");
    expect(sql).toContain("grant execute on function public.update_mcp_connection");
    expect(sql).toContain("to service_role");
  });

  it("replaces the broken text credential RPC with bytea parameters", () => {
    const sql = readFileSync(
      path.resolve("supabase/migrations/20260719124735_fix_update_mcp_connection_bytea.sql"),
      "utf8",
    ).toLowerCase();
    expect(sql).toContain("drop function if exists public.update_mcp_connection");
    expect(sql).toContain("new_encrypted_credential bytea");
    expect(sql).toContain("new_credential_iv bytea");
    expect(sql).toContain("new_credential_tag bytea");
    expect(sql).toContain("octet_length(new_encrypted_credential) > 0");
    expect(sql).toContain("nullif(new_encrypted_credential, '\\x'::bytea)");
  });
});
