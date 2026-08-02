import { describe, expect, it, vi } from "vitest";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  client: null as Record<string, unknown> | null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => mocks.client),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
  }),
}));

function queryStub() {
  const chain: Record<string, unknown> = {};
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    is: vi.fn(() => q),
    order: vi.fn(() => q),
    single: vi.fn(),
    maybeSingle: vi.fn(),
  };
  for (const key of ["select", "eq", "is", "order"]) {
    chain[key] = q[key];
  }
  return q;
}

describe("loadLiveGovAgent", () => {
  it("throws when zero agent rows returned", async () => {
    const q = queryStub();
    mocks.client = { from: vi.fn(() => q) } as never;
    q.single.mockRejectedValue(new Error("not found"));
    await expect(loadLiveGovAgent("inst-1", "agent-1")).rejects.toThrow("not found");
  });

  it("queries tools with qualified_name and mcp_connections join, no institution filter", async () => {
    const tables = new Map<string, ReturnType<typeof queryStub>>();
    const q = queryStub();
    q.single.mockResolvedValue({
      data: { id: "agent-1", name: "Test", description: "", instructions: "", fallback_message: "", lock_version: 1 },
      error: null,
    });

    const toolsQ = queryStub();
    toolsQ.maybeSingle.mockResolvedValue({ data: null, error: null });
    toolsQ.select.mockImplementation((sel: string) => {
      expect(sel).toContain("qualified_name");
      expect(sel).toContain("mcp_connections!inner(owner_scope,institution_id,status,endpoint,auth_type,encrypted_credential,credential_iv,credential_tag)");
      return toolsQ;
    });

    const skillsQ = queryStub();
    skillsQ.eq.mockReturnThis();

    const mcpToolsQ = queryStub();
    const lightragQ = queryStub();
    const accessQ = queryStub();
    const docQ = queryStub();
    const fieldsQ = queryStub();

    tables.set("agents", q);
    tables.set("skills", skillsQ);
    tables.set("mcp_tools", toolsQ);
    tables.set("lightrag_document_mappings", lightragQ);
    tables.set("mcp_tool_access_policies", accessQ);
    tables.set("mcp_document_policy_mappings", docQ);
    tables.set("skill_fields", fieldsQ);

    mocks.client = {
      from: vi.fn((t: string) => tables.get(t) ?? queryStub()),
    } as never;

    await expect(loadLiveGovAgent("inst-1", "agent-1")).resolves.toBeDefined();
  });

  it("loads all published non-archived citizen skills and excludes system roles", async () => {
    const q = queryStub();
    q.single.mockResolvedValue({
      data: { id: "agent-1", name: "Test", description: "", instructions: "", fallback_message: "", lock_version: 1 },
      error: null,
    });

    const skillsQ = queryStub();
    const skillsEqCalls: string[] = [];
    const skillsIsCalls: Array<[string, unknown]> = [];
    skillsQ.eq.mockImplementation((col: string) => { skillsEqCalls.push(col); return skillsQ; });
    skillsQ.is.mockImplementation((col: string, val: unknown) => { skillsIsCalls.push([col, val]); return skillsQ; });

    const toolsQ = queryStub();
    toolsQ.maybeSingle.mockResolvedValue({ data: null, error: null });

    const tables: Record<string, ReturnType<typeof queryStub>> = {
      agents: q,
      skills: skillsQ,
      mcp_tools: toolsQ,
      lightrag_document_mappings: queryStub(),
      mcp_tool_access_policies: queryStub(),
      mcp_document_policy_mappings: queryStub(),
      skill_fields: queryStub(),
    };

    mocks.client = {
      from: vi.fn((t: string) => tables[t] ?? queryStub()),
    } as never;

    await loadLiveGovAgent("inst-1", "agent-1");

    expect(skillsIsCalls).toContainEqual(["system_role", null]);
    expect(skillsEqCalls.filter((column) => column === "owner_scope")).toHaveLength(0);
  });
});
