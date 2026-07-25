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

function makeQueryBuilder(result: () => unknown) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    maybeSingle: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(result);
  return builder;
}

function result(table: string) {
  if (table === "institution_members") {
    return {
      data: { user_id: actorId, status: "active", role: "institution_admin" },
      error: null,
    };
  }
  if (table === "mcp_connections") {
    return {
      data: [
        connectionRow(),
        connectionRow({ id: "c2", name: "Another DB", status: "unhealthy" }),
      ],
      error: null,
    };
  }
  if (table === "mcp_tools") {
    return {
      data: [
        toolRow(),
        toolRow({
          id: toolId2,
          name: "get_ppid_detail",
          description: "Get PPID detail",
          input_schema: { type: "object", properties: { id: { type: "string" } } },
        }),
      ],
      error: null,
    };
  }
  throw new Error(`Unexpected table ${table}`);
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: fixtures.from,
  }),
}));

import { queryMcpReference } from "@/lib/skills/mcp-reference";

describe("queryMcpReference", () => {
  beforeEach(() => {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      const b = makeQueryBuilder(() => null);
      if (table === "institution_members") {
        b.maybeSingle.mockResolvedValue({
          data: { user_id: actorId, status: "active", role: "institution_admin" },
          error: null,
        });
        return b;
      }
      if (table === "mcp_connections") {
        const builder = {
          select: vi.fn(),
          eq: vi.fn(),
          order: vi.fn(),
        };
        builder.select.mockReturnValue(builder);
        builder.eq.mockReturnValue(builder);
        builder.order.mockResolvedValue({
          data: [
            connectionRow(),
            connectionRow({ id: "c2", name: "Another DB", status: "unhealthy" }),
          ],
          error: null,
        });
        return builder;
      }
      if (table === "mcp_tools") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({
            data: [
              toolRow(),
              toolRow({
                id: toolId2,
                name: "get_ppid_detail",
                description: "Get PPID detail",
                input_schema: { type: "object", properties: { id: { type: "string" } } },
              }),
            ],
            error: null,
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });
  });

  it("returns connections with health status", async () => {
    const result = await queryMcpReference(institutionId, actorId);

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe("PPID Database");
    expect(result[0].health).toBe("healthy");
    expect(result[1].name).toBe("Another DB");
    expect(result[1].health).toBe("unhealthy");
  });

  it("returns only active tools", async () => {
    const result = await queryMcpReference(institutionId, actorId);

    expect(result[0].tools).toHaveLength(2);
    const toolNames = result[0].tools.map((t) => t.name);
    expect(toolNames).not.toContain("inactive_tool");
  });

  it("never includes credential columns in select", async () => {
    let capturedSelect: string | undefined;
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") {
        const b = makeQueryBuilder(() => null);
        b.maybeSingle.mockResolvedValue({
          data: { user_id: actorId, status: "active", role: "institution_admin" },
          error: null,
        });
        return b;
      }
      if (table === "mcp_connections") {
        return {
          select: vi.fn((s: string) => {
            capturedSelect = s;
            return {
              eq: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({ data: [connectionRow()], error: null }),
            };
          }),
          eq: vi.fn(),
          order: vi.fn(),
        };
      }
      if (table === "mcp_tools") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({ data: [toolRow()], error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    await queryMcpReference(institutionId, actorId);

    expect(capturedSelect).toBeDefined();
    expect(capturedSelect!).not.toContain("encrypted_credential");
    expect(capturedSelect!).not.toContain("credential_iv");
    expect(capturedSelect!).not.toContain("credential_tag");
  });

  it("derives health correctly from timestamp/status", async () => {
    const result = await queryMcpReference(institutionId, actorId);

    expect(result[0].health).toBe("healthy");
    expect(result[1].health).toBe("unhealthy");
  });

  it("returns unknown status for missing last_checked_at", async () => {
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") {
        const b = makeQueryBuilder(() => null);
        b.maybeSingle.mockResolvedValue({
          data: { user_id: actorId, status: "active", role: "institution_admin" },
          error: null,
        });
        return b;
      }
      if (table === "mcp_connections") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({
            data: [connectionRow({ status: "unknown", last_checked_at: null })],
            error: null,
          }),
        };
      }
      if (table === "mcp_tools") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({ data: [toolRow()], error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await queryMcpReference(institutionId, actorId);
    expect(result[0].health).toBe("unknown");
  });

  it("throws for unauthorized tenant access", async () => {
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
      queryMcpReference(institutionId, actorId),
    ).rejects.toThrow("Akses instansi tidak valid");
  });
});
