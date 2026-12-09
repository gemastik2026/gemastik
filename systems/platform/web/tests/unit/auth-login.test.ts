import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirect, apiServerRequest } = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw Object.assign(new Error(`redirect:${path}`), { path });
  }),
  apiServerRequest: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import { login } from "@/lib/auth/actions";

describe("login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("routes a platform admin to the platform portal", async () => {
    apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      data: {
        user: {
          userId: "authenticated-user",
          email: "admin@example.go.id",
          displayName: null,
          globalRole: "platform_admin",
          memberships: [],
        },
      },
    });
    const form = new FormData();
    form.set("email", "admin@example.go.id");
    form.set("password", "correct-password");

    await expect(login(form)).rejects.toMatchObject({ path: "/platform" });
    expect(apiServerRequest).toHaveBeenCalledWith("/api/auth/login", {
      method: "POST",
      body: { email: "admin@example.go.id", password: "correct-password" },
    });
  });

  it("routes an institution admin to its workspace", async () => {
    apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      data: {
        user: {
          userId: "institution-user",
          email: "admin@ppid.go.id",
          displayName: null,
          globalRole: null,
          memberships: [
            {
              institutionSlug: "ppid",
              institutionStatus: "active",
              membershipStatus: "active",
              role: "institution_admin",
            },
          ],
        },
      },
    });
    const form = new FormData();
    form.set("email", "admin@ppid.go.id");
    form.set("password", "correct-password");

    await expect(login(form)).rejects.toMatchObject({ path: "/workspace/ppid" });
  });

  it("returns a safe error for invalid credentials", async () => {
    apiServerRequest.mockResolvedValue({
      ok: false,
      status: 401,
      error: "INVALID_CREDENTIALS",
      data: null,
    });
    const form = new FormData();
    form.set("email", "admin@example.go.id");
    form.set("password", "wrong-password");

    await expect(login(form)).resolves.toEqual({
      error: "Email atau password tidak valid.",
    });
  });
});
