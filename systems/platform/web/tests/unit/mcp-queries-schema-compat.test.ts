import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlatformManagementContext } from "@/lib/resources/management-context";

const fixtures = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
}));

vi.mock("@/lib/api/server-request", () => ({
  apiServerRequest: fixtures.apiServerRequest,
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

describe("MCP collection schema compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fails closed when the Platform collection API is unavailable", async () => {
    fixtures.apiServerRequest.mockResolvedValue({
      status: 500,
      ok: false,
      data: null,
      error: "INTERNAL_ERROR",
    });

    await expect(
      getMcpConnectionPage({
        management,
        ownerFilter: { kind: "all" },
        query: { cursor: null, limit: 25 },
      }),
    ).rejects.toThrow("Daftar koneksi MCP tidak dapat dimuat.");
  });
});
