import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  inviteUserByEmail: vi.fn(),
  generateLink: vi.fn(),
  invalidateGovAgentRuntimeCache: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: mocks.rpc,
    from: mocks.from,
    auth: {
      admin: {
        inviteUserByEmail: mocks.inviteUserByEmail,
        generateLink: mocks.generateLink,
      },
    },
  }),
}));

vi.mock("@/lib/gov-agent/runtime-cache", () => ({
  invalidateGovAgentRuntimeCache: mocks.invalidateGovAgentRuntimeCache,
}));

import { createProductionInstitutionAdminPort } from "@/lib/institutions/service";

describe("production institution invitation port", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.inviteUserByEmail.mockReset();
    mocks.generateLink.mockReset();
    mocks.invalidateGovAgentRuntimeCache.mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("uses the RPC id with known input without a fragile follow-up select", async () => {
    mocks.rpc.mockResolvedValue({
      data: "00000000-0000-4000-8000-000000000011",
      error: null,
    });
    const port = createProductionInstitutionAdminPort();

    const invitation = await port.insertInvitation({
      institutionId: "00000000-0000-4000-8000-000000000010",
      email: "admin@ppid.go.id",
      invitedBy: "00000000-0000-4000-8000-000000000001",
      expiresAt: "2026-07-26T00:00:00.000Z",
    });

    expect(invitation).toMatchObject({
      id: "00000000-0000-4000-8000-000000000011",
      institutionId: "00000000-0000-4000-8000-000000000010",
      email: "admin@ppid.go.id",
      status: "pending",
    });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("uses Supabase email invitation delivery by default", async () => {
    mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    const port = createProductionInstitutionAdminPort();

    await port.sendAuthInvitation({
      email: "admin@ppid.go.id",
      redirectTo: "https://platform.example.go.id/auth/confirm",
    });

    expect(mocks.inviteUserByEmail).toHaveBeenCalledWith("admin@ppid.go.id", {
      redirectTo: "https://platform.example.go.id/auth/confirm",
    });
    expect(mocks.generateLink).not.toHaveBeenCalled();
  });

  it("uses a no-delivery Auth link only behind every development E2E gate", async () => {
    vi.stubEnv("RUN_PLATFORM_E2E", "true");
    vi.stubEnv("SUPABASE_TEST_TARGET_CONFIRMED", "true");
    vi.stubEnv("SUPABASE_AUTH_TEST_NO_EMAIL", "true");
    mocks.generateLink.mockResolvedValue({ data: { properties: { action_link: "secret" }, user: { id: "user-1" } }, error: null });
    const port = createProductionInstitutionAdminPort();

    await port.sendAuthInvitation({
      email: "fixture@example.com",
      redirectTo: "http://127.0.0.1:3000/auth/confirm",
    });

    expect(mocks.generateLink).toHaveBeenCalledWith({
      type: "invite",
      email: "fixture@example.com",
      options: { redirectTo: "http://127.0.0.1:3000/auth/confirm" },
    });
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("invalidates the runtime cache atomically with an institution status change", async () => {
    const institutionId = "00000000-0000-4000-8000-000000000031";
    const update = {
      update: vi.fn(() => update),
      eq: vi.fn(() => update),
      select: vi.fn(() => update),
      single: vi.fn().mockResolvedValue({
        data: {
          id: institutionId,
          name: "Kabupaten Contoh",
          slug: "kab-contoh",
          status: "inactive",
          deactivated_at: "2026-08-06T00:00:00.000Z",
          created_by: "00000000-0000-4000-8000-000000000001",
        },
        error: null,
      }),
    };
    mocks.from.mockReturnValue(update);
    const port = createProductionInstitutionAdminPort();

    const institution = await port.updateInstitutionStatus(institutionId, "inactive");

    expect(institution.status).toBe("inactive");
    expect(mocks.invalidateGovAgentRuntimeCache).toHaveBeenCalledTimes(1);
  });

  it("does not invalidate the runtime cache when the status update fails", async () => {
    const update = {
      update: vi.fn(() => update),
      eq: vi.fn(() => update),
      select: vi.fn(() => update),
      single: vi.fn().mockResolvedValue({ data: null, error: { message: "boom" } }),
    };
    mocks.from.mockReturnValue(update);
    const port = createProductionInstitutionAdminPort();

    await expect(
      port.updateInstitutionStatus("00000000-0000-4000-8000-000000000031", "inactive"),
    ).rejects.toThrow("Status instansi tidak dapat diperbarui.");
    expect(mocks.invalidateGovAgentRuntimeCache).not.toHaveBeenCalled();
  });
});
