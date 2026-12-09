import { describe, expect, it } from "vitest";
import { authorizeInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  canManageOwner,
  createInstitutionManagementContext,
  createPlatformManagementContext,
  parseResourceOwnerFilter,
  resolveResourceOwnerFilter,
  resolveTargetOwner,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";

const ACTOR_ID = "20000000-0000-4000-8000-000000000001";
const HOME_INSTITUTION_ID = "20000000-0000-4000-8000-000000000002";
const FOREIGN_INSTITUTION_ID = "20000000-0000-4000-8000-000000000003";

const institutionActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "workspace-admin@example.go.id",
  displayName: "Workspace Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: HOME_INSTITUTION_ID,
      institutionSlug: "home",
      institutionName: "Home Institution",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

const platformActor: VerifiedActor = {
  ...institutionActor,
  globalRole: "platform_admin",
  memberships: [],
};

const homeOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: HOME_INSTITUTION_ID,
  institutionSlug: "home",
  institutionName: "Home Institution",
  institutionStatus: "active",
};

const foreignOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: FOREIGN_INSTITUTION_ID,
  institutionSlug: "foreign",
  institutionName: "Foreign Institution",
  institutionStatus: "active",
};

describe("owner-scoped management security", () => {
  it("does not leak whether a foreign owner ID exists", () => {
    const context = createInstitutionManagementContext(
      {
        actor: institutionActor,
        membership: authorizeInstitutionAdmin(institutionActor, "home"),
      },
      "home",
    );

    expect(resolveTargetOwner(context, foreignOwner)).toBeNull();
    expect(canManageOwner(context, foreignOwner)).toBe(false);
  });

  it("does not accept owner, role, or institution claims from a browser-shaped value", () => {
    const context = {
      kind: "institution_admin",
      actorId: ACTOR_ID,
      scope: {
        kind: "institution",
        institutionId: FOREIGN_INSTITUTION_ID,
        institutionSlug: "foreign",
      },
    } as Parameters<typeof canManageOwner>[0];

    expect(canManageOwner(context, foreignOwner)).toBe(false);
    expect(resolveTargetOwner(context, homeOwner)).toBeNull();
  });

  it("ignores owner, role, and institution claims in request data", () => {
    const platformContext = createPlatformManagementContext(platformActor);
    const institutionContext = createInstitutionManagementContext(
      {
        actor: institutionActor,
        membership: authorizeInstitutionAdmin(institutionActor, "home"),
      },
      "home",
    );
    const requestData = {
      ownerScope: "institution",
      role: "institution_admin",
      institutionId: FOREIGN_INSTITUTION_ID,
      institutionSlug: "foreign",
    };

    expect(resolveResourceOwnerFilter(platformContext, requestData)).toEqual({ kind: "all" });
    expect(resolveResourceOwnerFilter(institutionContext, requestData)).toEqual({
      kind: "institution",
      institutionId: HOME_INSTITUTION_ID,
    });
  });

  it("validates owner filter query values server-side (All/Platform/uuid only)", () => {
    expect(parseResourceOwnerFilter(undefined)).toEqual({ kind: "all" });
    expect(parseResourceOwnerFilter("all")).toEqual({ kind: "all" });
    expect(parseResourceOwnerFilter("platform")).toEqual({ kind: "platform" });
    expect(parseResourceOwnerFilter(FOREIGN_INSTITUTION_ID)).toEqual({
      kind: "institution",
      institutionId: FOREIGN_INSTITUTION_ID,
    });
    expect(parseResourceOwnerFilter(["all"])).toEqual({ kind: "all" });
  });

  it("degrades malformed or fabricated owner filter values to All", () => {
    for (const value of [
      "",
      "owned-by-attacker",
      "not-a-uuid",
      "global",
      "platform_admin",
      "1",
      "null",
      "undefined",
    ]) {
      expect(parseResourceOwnerFilter(value)).toEqual({ kind: "all" });
    }
  });
});
