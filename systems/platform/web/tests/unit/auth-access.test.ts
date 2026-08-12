import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/request";
import type { VerifiedActor } from "@/lib/auth/types";

const { createServerSupabase } = vi.hoisted(() => ({ createServerSupabase: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase }));

import {
  authorizeInstitutionAdmin,
  authorizePlatform,
  authorizeWorkspace,
  requireInstitutionAdmin,
} from "@/lib/auth/access";
import {
  requireApiInstitutionAdmin,
  requireApiPlatformAdmin,
} from "@/lib/api/auth";

const admin: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: "00000000-0000-4000-8000-000000000010",
    institutionSlug: "ppid-bojonegoro",
    institutionName: "PPID Bojonegoro",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

const member: VerifiedActor = {
  ...admin,
  memberships: [{ ...admin.memberships[0], role: "member" }],
};

function fakeSupabase(actor: VerifiedActor | null): unknown {
  const claims = actor
    ? { data: { claims: { sub: actor.id } }, error: null }
    : { data: { claims: {} }, error: null };
  const profile = actor
    ? {
        id: actor.id,
        email: actor.email,
        display_name: actor.displayName,
        global_role: actor.globalRole,
        disabled_at: actor.disabled ? "2026-01-01T00:00:00Z" : null,
      }
    : null;
  const memberships = actor
    ? actor.memberships.map((membership) => ({
        status: membership.membershipStatus,
        role: membership.role,
        institutions: {
          id: membership.institutionId,
          slug: membership.institutionSlug,
          name: membership.institutionName,
          status: membership.institutionStatus,
          logo_path: null,
        },
      }))
    : [];
  return {
    auth: { getClaims: vi.fn(async () => claims) },
    from: vi.fn((table: string) => {
      if (table === "profiles") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          single: vi.fn(async () => ({
            data: profile,
            error: profile ? null : { message: "not found" },
          })),
        };
      }
      if (table === "institution_members") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn(async () => ({ data: memberships, error: null })),
        };
      }
      throw new Error(`unexpected table ${table}`);
    }),
  };
}

describe("authorization", () => {
  it("keeps the two roles mutually exclusive", () => {
    expect(() => authorizePlatform(admin)).toThrow("platform_admin required");
    expect(authorizeWorkspace(admin, "ppid-bojonegoro").institutionId)
      .toBe("00000000-0000-4000-8000-000000000010");
  });

  it("blocks disabled institutions and memberships", () => {
    expect(() => authorizeWorkspace({
      ...admin,
      memberships: [{ ...admin.memberships[0], institutionStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("institution inactive");
    expect(() => authorizeWorkspace({
      ...admin,
      memberships: [{ ...admin.memberships[0], membershipStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("membership inactive");
  });

  it("rejects an account with more than one active institution membership", () => {
    const ambiguous = {
      ...admin,
      memberships: [
        ...admin.memberships,
        {
          ...admin.memberships[0],
          institutionId: "00000000-0000-4000-8000-000000000011",
          institutionSlug: "pemkab-bojonegoro",
          institutionName: "Pemkab Bojonegoro",
        },
      ],
    };

    expect(() => authorizeWorkspace(ambiguous, "ppid-bojonegoro"))
      .toThrow("single active institution membership required");
  });

  it("does not treat platform role as tenant membership", () => {
    const platform = { ...admin, globalRole: "platform_admin" as const, memberships: [] };
    expect(authorizePlatform(platform).id).toBe(platform.id);
    expect(() => authorizeWorkspace(platform, "ppid-bojonegoro"))
      .toThrow("institution membership required");
  });
});

describe("authorizeInstitutionAdmin", () => {
  it("returns the membership when the active membership role is institution_admin", () => {
    const membership = authorizeInstitutionAdmin(admin, "ppid-bojonegoro");
    expect(membership.role).toBe("institution_admin");
    expect(membership.institutionId)
      .toBe("00000000-0000-4000-8000-000000000010");
  });

  it("rejects a regular active institution member", () => {
    expect(() => authorizeInstitutionAdmin(member, "ppid-bojonegoro"))
      .toThrow("institution admin required");
  });

  it("still rejects inactive institutions and memberships before the role check", () => {
    expect(() => authorizeInstitutionAdmin({
      ...admin,
      memberships: [{ ...admin.memberships[0], institutionStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("institution inactive");
    expect(() => authorizeInstitutionAdmin({
      ...admin,
      memberships: [{ ...admin.memberships[0], membershipStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("membership inactive");
  });

  it("rejects a tenant mismatch for a membership in another workspace", () => {
    expect(() => authorizeInstitutionAdmin(admin, "other-workspace"))
      .toThrow("institution membership required");
  });
});

describe("requireInstitutionAdmin (page helper)", () => {
  beforeEach(() => {
    createServerSupabase.mockReset();
  });

  it("redirects to login when no verified actor exists", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(null));
    await expect(requireInstitutionAdmin("ppid-bojonegoro"))
      .rejects.toThrow("redirect:/login");
  });

  it("rejects a regular active institution member instead of redirecting to the workspace", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(member));
    await expect(requireInstitutionAdmin("ppid-bojonegoro"))
      .rejects.toThrow("redirect:/login?error=workspace-blocked");
  });

  it("returns the admin actor and membership for an institution admin", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(admin));
    const authorized = await requireInstitutionAdmin("ppid-bojonegoro");
    expect(authorized.actor.id).toBe(admin.id);
    expect(authorized.membership.role).toBe("institution_admin");
  });
});

describe("requireApiInstitutionAdmin", () => {
  beforeEach(() => {
    createServerSupabase.mockReset();
  });

  it("returns a stable 401 API error when no verified actor exists", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(null));
    const caught = await requireApiInstitutionAdmin("ppid-bojonegoro")
      .then(() => null, (error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(401);
    expect((caught as ApiRequestError).code).toBe("UNAUTHENTICATED");
  });

  it("rejects a regular active institution member with the established 403 API authorization response", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(member));
    const caught = await requireApiInstitutionAdmin("ppid-bojonegoro")
      .then(() => null, (error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe("INSTITUTION_ADMIN_REQUIRED");
  });

  it("returns the established 403 for a tenant mismatch", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(admin));
    const caught = await requireApiInstitutionAdmin("other-workspace")
      .then(() => null, (error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe("INSTITUTION_ADMIN_REQUIRED");
  });

  it("resolves the authorized admin for a valid institution admin", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(admin));
    const authorized = await requireApiInstitutionAdmin("ppid-bojonegoro");
    expect(authorized.actor.id).toBe(admin.id);
    expect(authorized.membership.role).toBe("institution_admin");
  });
});

describe("requireApiPlatformAdmin", () => {
  beforeEach(() => {
    createServerSupabase.mockReset();
  });

  it("returns a stable 401 API error when no verified actor exists", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(null));
    const caught = await requireApiPlatformAdmin()
      .then(() => null, (error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(401);
    expect((caught as ApiRequestError).code).toBe("UNAUTHENTICATED");
  });

  it("rejects a verified actor without the platform role", async () => {
    createServerSupabase.mockResolvedValue(fakeSupabase(admin));
    const caught = await requireApiPlatformAdmin()
      .then(() => null, (error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe("PLATFORM_ADMIN_REQUIRED");
  });

  it("returns the verified active platform admin", async () => {
    const platform = { ...admin, globalRole: "platform_admin" as const, memberships: [] };
    createServerSupabase.mockResolvedValue(fakeSupabase(platform));
    await expect(requireApiPlatformAdmin()).resolves.toMatchObject({
      id: platform.id,
      globalRole: "platform_admin",
    });
  });
});
