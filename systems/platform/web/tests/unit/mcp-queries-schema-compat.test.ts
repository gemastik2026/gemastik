import { beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: fixtures.from }),
}));

import { getMcpConnectionPage } from "@/lib/mcp/queries";

function legacyInstitutionBuilder() {
  let incompatibleScopeColumn = false;
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    ilike: vi.fn(),
    or: vi.fn(),
    then: (
      resolve: (result: { data: unknown[] | null; error: { code: string } | null }) => unknown,
    ) => resolve(incompatibleScopeColumn
      ? { data: null, error: { code: "42703" } }
      : { data: [], error: null }),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockImplementation((column: string) => {
    if (column === "owner_scope") incompatibleScopeColumn = true;
    return builder;
  });
  builder.is.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.limit.mockReturnValue(builder);
  builder.ilike.mockReturnValue(builder);
  builder.or.mockReturnValue(builder);
  return builder;
}

describe("MCP collection schema compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads an institution collection when its MCP schema has no owner_scope column", async () => {
    fixtures.from.mockReturnValue(legacyInstitutionBuilder());

    await expect(getMcpConnectionPage(
      {
        kind: "institution",
        institutionId: "00000000-0000-4000-8000-000000000001",
        institutionSlug: "ppid",
      },
      { cursor: null, limit: 25 },
    )).resolves.toMatchObject({ items: [], filtered: false });
  });
});
