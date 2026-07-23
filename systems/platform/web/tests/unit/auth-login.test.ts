import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirect, signInWithPassword, getUser, profileEq, membershipEq } = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw Object.assign(new Error(`redirect:${path}`), { path });
  }),
  signInWithPassword: vi.fn(),
  getUser: vi.fn(),
  profileEq: vi.fn(),
  membershipEq: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { signInWithPassword, getUser, signOut: vi.fn() },
    from: (table: string) => {
      if (table === "profiles") {
        const query = {
          select: vi.fn(() => query),
          eq: profileEq.mockImplementation(() => query),
          single: vi.fn(async () => profileEq.mock.calls.length
            ? { data: { global_role: "platform_admin", disabled_at: null } }
            : { data: null, error: { code: "PGRST116" } }),
        };
        return query;
      }
      const query = {
        select: vi.fn(() => query),
        eq: membershipEq.mockImplementation(() => query),
        limit: vi.fn(() => query),
        maybeSingle: vi.fn(async () => ({ data: null })),
      };
      return query;
    },
  }),
}));

import { login } from "@/lib/auth/actions";

describe("login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signInWithPassword.mockResolvedValue({ error: null });
    getUser.mockResolvedValue({ data: { user: { id: "authenticated-user" } }, error: null });
  });

  it("routes using only the authenticated user's profile", async () => {
    const form = new FormData();
    form.set("email", "admin@example.go.id");
    form.set("password", "correct-password");

    await expect(login(form)).rejects.toMatchObject({ path: "/platform" });
    expect(getUser).toHaveBeenCalledOnce();
    expect(profileEq).toHaveBeenCalledWith("id", "authenticated-user");
  });
});
