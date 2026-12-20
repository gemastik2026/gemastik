import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/request";
import type { VerifiedActor } from "@/lib/auth/types";

const { apiServerRequest } = vi.hoisted(() => ({ apiServerRequest: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import {
  authorizeInstitutionAdmin,
  authorizePlatform,
  authorizeWorkspace,
  requireInstitutionAdmin,
} from "@/lib/auth/access";
import { requireApiInstitutionAdmin, requireApiPlatformAdmin } from "@/lib/api/auth";

const admin: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: "00000000-0000-4000-8000-000000000010",
      institutionSlug: "ppid-bojonegoro",
      institutionName: "PPID Bojonegoro",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

const member: VerifiedActor = {
  ...admin,
  memberships: [{ ...requiredValue(admin.memberships[0]), role: "member" }],
};

function fakeSession(actor: VerifiedActor | null) {
  if (!actor) {
    return { ok: false, status: 401, error: "UNAUTHENTICATED", data: null };
  }
  return {
    ok: true,
    status: 200,
    error: null,
    data: {
      user: {
        userId: actor.id,
        email: actor.email,
        displayName: actor.displayName,
        globalRole: actor.globalRole,
        disabled: actor.disabled,
        memberships: actor.memberships.map((membership) => ({
          institutionId: membership.institutionId,
          institutionSlug: membership.institutionSlug,
          institutionName: membership.institutionName,
          institutionLogoPath: null,
          institutionStatus: membership.institutionStatus,
          membershipStatus: membership.membershipStatus,
          role: membership.role,
        })),
      },
    },
  };
}

function mockActor(actor: VerifiedActor | null) {
  apiServerRequest.mockResolvedValue(fakeSession(actor));
}

describe("authorization", () => {
  it("keeps the two roles mutually exclusive", () => {
    expect(() => authorizePlatform(admin)).toThrow("platform_admin required");
    expect(authorizeWorkspace(admin, "ppid-bojonegoro").institutionId).toBe(
      "00000000-0000-4000-8000-000000000010",
    );
  });

  it("blocks disabled institutions and memberships", () => {
    expect(() =>
      authorizeWorkspace(
        {
          ...admin,
          memberships: [{ ...requiredValue(admin.memberships[0]), institutionStatus: "inactive" }],
        },
        "ppid-bojonegoro",
      ),
    ).toThrow("institution inactive");
    expect(() =>
      authorizeWorkspace(
        {
          ...admin,
          memberships: [{ ...requiredValue(admin.memberships[0]), membershipStatus: "inactive" }],
        },
        "ppid-bojonegoro",
      ),
    ).toThrow("membership inactive");
  });

  it("scopes each request to one verified membership when an account has several", () => {
    const multi = {
      ...admin,
      memberships: [
        requiredValue(admin.memberships[0]),
        {
          ...requiredValue(admin.memberships[0]),
          institutionId: "00000000-0000-4000-8000-000000000011",
          institutionSlug: "pemkab-bojonegoro",
          institutionName: "Pemkab Bojonegoro",
        },
      ],
    };

    expect(authorizeWorkspace(multi, "ppid-bojonegoro").institutionId).toBe(
      "00000000-0000-4000-8000-000000000010",
    );
    expect(authorizeWorkspace(multi, "pemkab-bojonegoro").institutionId).toBe(
      "00000000-0000-4000-8000-000000000011",
    );
    expect(() => authorizeWorkspace(multi, "other-workspace")).toThrow(
      "institution membership required",
    );
  });

  it("does not treat platform role as tenant membership", () => {
    const platform = { ...admin, globalRole: "platform_admin" as const, memberships: [] };
    expect(authorizePlatform(platform).id).toBe(platform.id);
    expect(() => authorizeWorkspace(platform, "ppid-bojonegoro")).toThrow(
      "institution membership required",
    );
  });
});

describe("authorizeInstitutionAdmin", () => {
  it("returns the membership when the active membership role is institution_admin", () => {
    const membership = authorizeInstitutionAdmin(admin, "ppid-bojonegoro");
    expect(membership.role).toBe("institution_admin");
    expect(membership.institutionId).toBe("00000000-0000-4000-8000-000000000010");
  });

  it("rejects a regular active institution member", () => {
    expect(() => authorizeInstitutionAdmin(member, "ppid-bojonegoro")).toThrow(
      "institution admin required",
    );
  });

  it("still rejects inactive institutions and memberships before the role check", () => {
    expect(() =>
      authorizeInstitutionAdmin(
        {
          ...admin,
          memberships: [{ ...requiredValue(admin.memberships[0]), institutionStatus: "inactive" }],
        },
        "ppid-bojonegoro",
      ),
    ).toThrow("institution inactive");
    expect(() =>
      authorizeInstitutionAdmin(
        {
          ...admin,
          memberships: [{ ...requiredValue(admin.memberships[0]), membershipStatus: "inactive" }],
        },
        "ppid-bojonegoro",
      ),
    ).toThrow("membership inactive");
  });

  it("rejects a tenant mismatch for a membership in another workspace", () => {
    expect(() => authorizeInstitutionAdmin(admin, "other-workspace")).toThrow(
      "institution membership required",
    );
  });
});

describe("requireInstitutionAdmin (page helper)", () => {
  beforeEach(() => {
    apiServerRequest.mockReset();
  });

  it("redirects to login when no verified actor exists", async () => {
    mockActor(null);
    await expect(requireInstitutionAdmin("ppid-bojonegoro")).rejects.toThrow("redirect:/login");
  });

  it("rejects a regular active institution member instead of redirecting to the workspace", async () => {
    mockActor(member);
    await expect(requireInstitutionAdmin("ppid-bojonegoro")).rejects.toThrow(
      "redirect:/login?error=workspace-blocked",
    );
  });

  it("returns the admin actor and membership for an institution admin", async () => {
    mockActor(admin);
    const authorized = await requireInstitutionAdmin("ppid-bojonegoro");
    expect(authorized.actor.id).toBe(admin.id);
    expect(authorized.membership.role).toBe("institution_admin");
  });
});

describe("requireApiInstitutionAdmin", () => {
  beforeEach(() => {
    apiServerRequest.mockReset();
  });

  it("returns a stable 401 API error when no verified actor exists", async () => {
    mockActor(null);
    const caught = await requireApiInstitutionAdmin("ppid-bojonegoro").then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiRequestError);
    const error = requireApiRequestError(caught);
    expect(error.status).toBe(401);
    expect(error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects a regular active institution member with the established 403 API authorization response", async () => {
    mockActor(member);
    const caught = await requireApiInstitutionAdmin("ppid-bojonegoro").then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiRequestError);
    const error = requireApiRequestError(caught);
    expect(error.status).toBe(403);
    expect(error.code).toBe("INSTITUTION_ADMIN_REQUIRED");
  });

  it("returns the established 403 for a tenant mismatch", async () => {
    mockActor(admin);
    const caught = await requireApiInstitutionAdmin("other-workspace").then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiRequestError);
    const error = requireApiRequestError(caught);
    expect(error.status).toBe(403);
    expect(error.code).toBe("INSTITUTION_ADMIN_REQUIRED");
  });

  it("resolves the authorized admin for a valid institution admin", async () => {
    mockActor(admin);
    const authorized = await requireApiInstitutionAdmin("ppid-bojonegoro");
    expect(authorized.actor.id).toBe(admin.id);
    expect(authorized.membership.role).toBe("institution_admin");
  });
});

describe("requireApiPlatformAdmin", () => {
  beforeEach(() => {
    apiServerRequest.mockReset();
  });

  it("returns a stable 401 API error when no verified actor exists", async () => {
    mockActor(null);
    const caught = await requireApiPlatformAdmin().then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiRequestError);
    const error = requireApiRequestError(caught);
    expect(error.status).toBe(401);
    expect(error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects a verified actor without the platform role", async () => {
    mockActor(admin);
    const caught = await requireApiPlatformAdmin().then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiRequestError);
    const error = requireApiRequestError(caught);
    expect(error.status).toBe(403);
    expect(error.code).toBe("PLATFORM_ADMIN_REQUIRED");
  });

  it("returns the verified active platform admin", async () => {
    const platform = { ...admin, globalRole: "platform_admin" as const, memberships: [] };
    mockActor(platform);
    await expect(requireApiPlatformAdmin()).resolves.toMatchObject({
      id: platform.id,
      globalRole: "platform_admin",
    });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requireApiRequestError(value: unknown): ApiRequestError {
  if (!(value instanceof ApiRequestError)) throw new Error("Error API tidak tersedia");
  return value;
}
