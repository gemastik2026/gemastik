import { describe, expect, it } from "vitest";
import {
  requireInstitutionAdmin,
  requirePlatformAdmin,
  requireWorkspace,
} from "../../src/common/access";
import type { Membership, RequestActor, UserActor } from "../../src/common/actor";

const DUKCAPIL_ID = "60000000-0000-4000-8000-000000000001";
const DPMPTSP_ID = "60000000-0000-4000-8000-000000000002";
const USER_ID = "70000000-0000-4000-8000-000000000001";

function membership(overrides: Partial<Membership> = {}): Membership {
  return {
    institutionId: DUKCAPIL_ID,
    institutionSlug: "dukcapil",
    institutionName: "Dukcapil",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
    ...overrides,
  };
}

function actor(overrides: Partial<UserActor> = {}): RequestActor {
  return {
    kind: "user",
    userId: USER_ID,
    email: "admin@example.go.id",
    displayName: "Admin",
    globalRole: null,
    disabled: false,
    sessionId: "00000000-0000-4000-8000-000000000099",
    memberships: [
      membership(),
      membership({
        institutionId: DPMPTSP_ID,
        institutionSlug: "dpmptsp",
        institutionName: "DPMPTSP",
      }),
    ],
    ...overrides,
  };
}

describe("workspace request access", () => {
  it("binds each request to the verified membership selected by slug", () => {
    const dukcapil = requireWorkspace(actor(), "dukcapil");
    const dpmptsp = requireWorkspace(actor(), "dpmptsp");

    expect(dukcapil.membership.institutionId).toBe(DUKCAPIL_ID);
    expect(dpmptsp.membership.institutionId).toBe(DPMPTSP_ID);
  });

  it("does not allow a slug the actor does not own", () => {
    expect(() => requireWorkspace(actor(), "ppid")).toThrow(
      expect.objectContaining({ status: 403, code: "INSTITUTION_MEMBERSHIP_REQUIRED" }),
    );
  });

  it("rejects inactive memberships and inactive institutions for that workspace", () => {
    expect(() =>
      requireWorkspace(
        actor({ memberships: [membership({ membershipStatus: "inactive" })] }),
        "dukcapil",
      ),
    ).toThrow(expect.objectContaining({ status: 403, code: "MEMBERSHIP_INACTIVE" }));

    expect(() =>
      requireWorkspace(
        actor({ memberships: [membership({ institutionStatus: "inactive" })] }),
        "dukcapil",
      ),
    ).toThrow(expect.objectContaining({ status: 403, code: "INSTITUTION_INACTIVE" }));
  });

  it("requires the institution admin role and never accepts the platform console role", () => {
    expect(() =>
      requireInstitutionAdmin(actor({ memberships: [membership({ role: "member" })] }), "dukcapil"),
    ).toThrow(expect.objectContaining({ status: 403, code: "INSTITUTION_ADMIN_REQUIRED" }));

    expect(() =>
      requirePlatformAdmin(actor({ memberships: [membership({ role: "member" })] })),
    ).toThrow(expect.objectContaining({ status: 403, code: "PLATFORM_ADMIN_REQUIRED" }));
  });

  it("rejects a platform admin from an institution workspace without membership", () => {
    expect(() =>
      requireWorkspace(actor({ globalRole: "platform_admin", memberships: [] }), "dukcapil"),
    ).toThrow(expect.objectContaining({ status: 403, code: "INSTITUTION_MEMBERSHIP_REQUIRED" }));
  });
});
