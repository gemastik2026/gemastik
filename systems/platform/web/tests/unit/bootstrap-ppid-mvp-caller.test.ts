import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const syncPorts = { marker: "production-sync-ports" };
  return {
    createAdminSupabase: vi.fn(),
    createProductionPpidAdapterSyncPorts: vi.fn(() => syncPorts),
    syncPpidAdapterConnection: vi.fn(),
    from: vi.fn(),
    syncPorts,
  };
});

vi.mock("@/lib/supabase/admin-node", () => ({
  createAdminSupabase: mocks.createAdminSupabase,
}));

vi.mock("@/lib/mcp/service", () => ({
  createProductionPpidAdapterSyncPorts: mocks.createProductionPpidAdapterSyncPorts,
  syncPpidAdapterConnection: mocks.syncPpidAdapterConnection,
}));

import { main } from "@/scripts/bootstrap-ppid-mvp";

function queryResult(data: unknown) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    single: vi.fn(),
    maybeSingle: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.single.mockResolvedValue({ data, error: null });
  builder.maybeSingle.mockResolvedValue({ data, error: null });
  return builder;
}

describe("bootstrap PPID MCP sync invocation", () => {
  const slug = "ppid";
  const institutionId = "00000000-0000-4000-8000-000000000702";
  const adminId = "00000000-0000-4000-8000-000000000701";
  const endpoint = "http://ppid-mcp-server:8001/mcp";
  const bearerToken = "n".repeat(32);
  const originalArgv = process.argv;

  beforeEach(() => {
    mocks.from.mockReset().mockImplementation((table: string) => {
      if (table === "institutions")
        return queryResult({ id: institutionId, slug, name: "PPID", status: "active" });
      if (table === "institution_members") return queryResult({ user_id: adminId });
      if (table === "profiles")
        return queryResult({
          email: "admin@example.test",
          display_name: "Admin",
          global_role: "institution_admin",
          disabled_at: null,
        });
      throw new Error(`Unexpected table ${table}`);
    });
    mocks.createAdminSupabase.mockReset().mockReturnValue({ from: mocks.from });
    mocks.createProductionPpidAdapterSyncPorts.mockClear().mockReturnValue(mocks.syncPorts);
    mocks.syncPpidAdapterConnection.mockReset().mockRejectedValue(new Error("stop-after-sync"));
    vi.stubEnv("PPID_ADAPTER_ENDPOINT", endpoint);
    vi.stubEnv("PPID_ADAPTER_BEARER_TOKEN", bearerToken);
    process.argv = [originalArgv[0], originalArgv[1], slug, "/tmp/ppid-source.md"];
  });

  afterEach(() => {
    process.argv = originalArgv;
    vi.unstubAllEnvs();
  });

  it("passes the CLI institution slug into the real sync request", async () => {
    await expect(main()).rejects.toThrow("stop-after-sync");

    expect(mocks.syncPpidAdapterConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        management: expect.objectContaining({
          kind: "institution_admin",
          actorId: adminId,
          scope: expect.objectContaining({
            kind: "institution",
            institutionId,
            institutionSlug: slug,
          }),
        }),
        institutionId,
        endpoint,
        bearerToken,
      }),
      mocks.syncPorts,
    );
  });
});
