import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn().mockResolvedValue({ auth: { signOut: mocks.signOut } }),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { logout } from "@/lib/auth/actions";

describe("management logout", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ends the Supabase session before redirecting to login", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    await logout();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledWith("/login?logout=success");
    expect(mocks.signOut.mock.invocationCallOrder[0]).toBeLessThan(mocks.redirect.mock.invocationCallOrder[0]);
  });

  it("does not claim logout success when sign-out fails", async () => {
    mocks.signOut.mockResolvedValue({ error: new Error("failed") });
    await expect(logout()).rejects.toThrow("Sesi tidak dapat diakhiri.");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
