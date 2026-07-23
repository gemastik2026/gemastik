import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  inviteUserByEmail: vi.fn(),
  generateLink: vi.fn(),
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

import { createProductionInstitutionAdminPort } from "@/lib/institutions/service";

describe("production institution invitation port", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.inviteUserByEmail.mockReset();
    mocks.generateLink.mockReset();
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
});
