import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlatformManagementContext } from "@/lib/resources/management-context";

const fixtures = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: fixtures.from }),
}));

import { getMcpConnectionPage } from "@/lib/mcp/queries";

const management = createPlatformManagementContext({
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

function failingBuilder() {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    ilike: vi.fn(),
    or: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.is.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.ilike.mockReturnValue(builder);
  builder.or.mockReturnValue(builder);
  builder.limit.mockResolvedValue({ data: null, error: { code: "42703", message: 'column "owner_scope" does not exist' } });
  return builder;
}

describe("MCP collection schema compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fails closed when the collection query hits an incompatible schema", async () => {
    fixtures.from.mockReturnValue(failingBuilder());

    await expect(getMcpConnectionPage({
      management,
      ownerFilter: { kind: "all" },
      query: { cursor: null, limit: 25 },
    })).rejects.toThrow("Daftar koneksi MCP tidak dapat dimuat.");
  });
});
