import { describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  from: vi.fn(),
}));

const institutionId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const connectionId = "00000000-0000-4000-8000-000000000003";
const toolId1 = "00000000-0000-4000-8000-000000000004";
const toolId2 = "00000000-0000-4000-8000-000000000005";

function connectionRow(overrides?: Record<string, unknown>) {
  return {
    id: connectionId,
    name: "PPID Database",
    status: "healthy",
    last_checked_at: "2026-07-26T00:00:00Z",
    ...overrides,
  };
}

function toolRow(overrides?: Record<string, unknown>) {
  return {
    id: toolId1,
    name: "search_ppid",
    description: "Search PPID records",
    input_schema: { type: "object", properties: { query: { type: "string" } } },
    is_active: true,
    connection_id: connectionId,
    institution_id: institutionId,
    ...overrides,
  };
}

type ScopeKind = "platform" | "institution";

function scopeBuilder() {
  const b = { select: vi.fn(), eq: vi.fn(), is: vi.fn(), in: vi.fn(), order: vi.fn(), maybeSingle: vi.fn(), single: vi.fn() };
  b.select.mockReturnValue(b);
  b.eq.mockReturnValue(b);
  b.is.mockReturnValue(b);
  b.in.mockReturnValue(b);
  b.order.mockReturnValue(b);
  b.maybeSingle.mockResolvedValue({ data: null, error: null });
  b.single.mockResolvedValue({ data: null, error: null });
  return b;
}

function makeResolvingBuilder(result: unknown) {
  const b = scopeBuilder();
  b.order.mockResolvedValue(result);
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: fixtures.from,
  }),
}));

import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { ResourceScope } from "@/lib/resources/scope";

const platformScope: ResourceScope = { kind: "platform" };
const institutionScope: ResourceScope = { kind: "institution", institutionId, institutionSlug: "test-org" };

function mockPlatformAdmin() {
  const b = scopeBuilder();
  b.single.mockResolvedValue({
    data: { global_role: "platform_admin", disabled_at: null },
    error: null,
  });
  return b;
}

function mockInstitutionMember() {
  const b = scopeBuilder();
  b.maybeSingle.mockResolvedValue({
    data: { user_id: actorId, status: "active", role: "institution_admin" },
    error: null,
  });
  return b;
}

describe("queryMcpReference", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockConnections(tables: Record<string, () => unknown>) {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "profiles") {
        return mockPlatformAdmin();
      }
      if (table === "institution_members") {
        return mockInstitutionMember();
      }
      if (table === "mcp_connections" || table === "mcp_tools") {
        const fn = tables[table] ?? (() => ({ data: [], error: null }));
        const result = fn();
        const b = makeResolvingBuilder(result);
        b.order.mockResolvedValue(result);
        return b;
      }
      throw new Error(`Unexpected table ${table}`);
    });
  }

  const toolOverrides = { id: toolId2, name: "get_ppid_detail", description: "Get PPID detail", input_schema: { type: "object", properties: { id: { type: "string" } } } };

  it("returns connections with health status for institution scope", async () => {
    mockConnections({
      mcp_connections: () => ({
        data: [connectionRow(), connectionRow({ id: "c2", name: "Another DB", status: "unhealthy" })],
        error: null,
      }),
      mcp_tools: () => ({
        data: [toolRow(), toolRow(toolOverrides)],
        error: null,
      }),
    });

    const result = await queryMcpReference(institutionScope, actorId);

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe("PPID Database");
    expect(result[0].health).toBe("healthy");
    expect(result[1].name).toBe("Another DB");
    expect(result[1].health).toBe("unhealthy");
  });

  it("loads institution references without requiring scope columns missing from either MCP schema version", async () => {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") return mockInstitutionMember();

      const builder = scopeBuilder();
      let incompatibleColumn = false;
      builder.eq.mockImplementation((column: string) => {
        if (
          (table === "mcp_connections" && column === "owner_scope")
          || (table === "mcp_tools" && column === "institution_id")
        ) {
          incompatibleColumn = true;
        }
        return builder;
      });
      builder.order.mockImplementation(async () => {
        if (incompatibleColumn) {
          return { data: null, error: { code: "PGRST204" } };
        }
        return table === "mcp_connections"
          ? { data: [connectionRow()], error: null }
          : { data: [toolRow()], error: null };
      });
      return builder;
    });

    const result = await queryMcpReference(institutionScope, actorId);

    expect(result).toEqual([
      {
        id: connectionId,
        name: "PPID Database",
        health: "healthy",
        tools: [{
          id: toolId1,
          name: "search_ppid",
          description: "Search PPID records",
          inputSchema: { type: "object", properties: { query: { type: "string" } } },
        }],
      },
    ]);
  });

  it("returns connections with health status for platform scope", async () => {
    mockConnections({
      mcp_connections: () => ({
        data: [connectionRow()],
        error: null,
      }),
      mcp_tools: () => ({
        data: [toolRow()],
        error: null,
      }),
    });

    const result = await queryMcpReference(platformScope, actorId);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("PPID Database");
    expect(result[0].health).toBe("healthy");
  });

  it("returns only active tools", async () => {
    mockConnections({
      mcp_connections: () => ({
        data: [connectionRow()],
        error: null,
      }),
      mcp_tools: () => ({
        data: [toolRow(), toolRow(toolOverrides)],
        error: null,
      }),
    });

    const result = await queryMcpReference(institutionScope, actorId);

    expect(result[0].tools).toHaveLength(2);
    const toolNames = result[0].tools.map((t) => t.name);
    expect(toolNames).not.toContain("inactive_tool");
  });

  it("never includes credential columns in select", async () => {
    let capturedSelect: string | undefined;
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") {
        return mockInstitutionMember();
      }
      if (table === "mcp_connections") {
        return {
          select: vi.fn((s: string) => {
            capturedSelect = s;
            return {
              eq: vi.fn().mockReturnThis(),
              is: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({ data: [connectionRow()], error: null }),
            };
          }),
          eq: vi.fn(),
          is: vi.fn(),
          order: vi.fn(),
        };
      }
      if (table === "mcp_tools") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          is: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({ data: [toolRow()], error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    await queryMcpReference(institutionScope, actorId);

    expect(capturedSelect).toBeDefined();
    expect(capturedSelect!).not.toContain("encrypted_credential");
    expect(capturedSelect!).not.toContain("credential_iv");
    expect(capturedSelect!).not.toContain("credential_tag");
  });

  it("derives health correctly from timestamp/status", async () => {
    mockConnections({
      mcp_connections: () => ({
        data: [connectionRow(), connectionRow({ id: "c2", name: "Another DB", status: "unhealthy" })],
        error: null,
      }),
      mcp_tools: () => ({
        data: [toolRow()],
        error: null,
      }),
    });

    const result = await queryMcpReference(institutionScope, actorId);

    expect(result[0].health).toBe("healthy");
    expect(result[1].health).toBe("unhealthy");
  });

  it("returns unknown status for missing last_checked_at", async () => {
    mockConnections({
      mcp_connections: () => ({
        data: [connectionRow({ status: "unknown", last_checked_at: null })],
        error: null,
      }),
      mcp_tools: () => ({
        data: [toolRow()],
        error: null,
      }),
    });

    const result = await queryMcpReference(institutionScope, actorId);
    expect(result[0].health).toBe("unknown");
  });

  it("throws for unauthorized institution access", async () => {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    await expect(
      queryMcpReference(institutionScope, actorId),
    ).rejects.toThrow("Akses instansi tidak valid");
  });

  it("throws for unauthorized platform access when not admin", async () => {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "profiles") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({
            data: { global_role: null, disabled_at: null },
            error: null,
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    await expect(
      queryMcpReference(platformScope, actorId),
    ).rejects.toThrow("Akses platform tidak valid");
  });

  it("filters connections by owner_scope for platform", async () => {
    const mcpConnBuilder = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [connectionRow()], error: null }) };
    const mcpToolBuilder = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockResolvedValue({ data: [toolRow()], error: null }) };

    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "profiles") return mockPlatformAdmin();
      if (table === "mcp_connections") return mcpConnBuilder;
      if (table === "mcp_tools") return mcpToolBuilder;
      throw new Error(`Unexpected table ${table}`);
    });

    await queryMcpReference(platformScope, actorId);

    expect(mcpConnBuilder.eq).toHaveBeenCalledWith("owner_scope", "platform");
    expect(mcpConnBuilder.is).toHaveBeenCalledWith("institution_id", null);
  });
});
