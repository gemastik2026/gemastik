import { describe, expect, it } from "vitest";
import { authorizeInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  canManageOwner,
  createInstitutionManagementContext,
  createPlatformManagementContext,
  isTrustedManagementActorContext,
  resolveResourceOwnerFilter,
  resolveTargetOwner,
  type ManagementActorContext,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000002";
const FOREIGN_INSTITUTION_ID = "10000000-0000-4000-8000-000000000003";

const institutionActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Institution Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: INSTITUTION_ID,
      institutionSlug: "alpha",
      institutionName: "Alpha",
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

const activeMembership = authorizeInstitutionAdmin(institutionActor, "alpha");

const institutionOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: INSTITUTION_ID,
  institutionSlug: "alpha",
  institutionName: "Alpha",
  institutionStatus: "active",
};

const foreignOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: FOREIGN_INSTITUTION_ID,
  institutionSlug: "foreign",
  institutionName: "Foreign",
  institutionStatus: "active",
};

describe("trusted management contexts", () => {
  it("creates the exact platform management context from an authorized actor", () => {
    const platform = createPlatformManagementContext(platformActor);

    expect(platform).toEqual({
      kind: "platform_admin",
      actorId: platformActor.id,
      createScope: { kind: "platform" },
    });
    expect(isTrustedManagementActorContext(platform)).toBe(true);
    expect(Object.isFrozen(platform)).toBe(true);
    expect(Object.isFrozen(platform.createScope)).toBe(true);
  });

  it("creates the exact institution management context from an active membership", () => {
    const workspace = createInstitutionManagementContext(
      { actor: institutionActor, membership: activeMembership },
      "alpha",
    );

    expect(workspace).toEqual({
      kind: "institution_admin",
      actorId: institutionActor.id,
      scope: {
        kind: "institution",
        institutionId: activeMembership.institutionId,
        institutionSlug: "alpha",
      },
    });
    expect(isTrustedManagementActorContext(workspace)).toBe(true);
    expect(Object.isFrozen(workspace)).toBe(true);
    expect(Object.isFrozen(workspace.scope)).toBe(true);
  });

  it("rejects a disabled platform actor", () => {
    expect(() =>
      createPlatformManagementContext({
        ...platformActor,
        disabled: true,
      }),
    ).toThrow();
  });

  it.each([
    ["disabled actor", { ...institutionActor, disabled: true }],
    [
      "inactive membership",
      {
        ...institutionActor,
        memberships: [
          {
            ...requiredValue(institutionActor.memberships[0]),
            membershipStatus: "inactive" as const,
          },
        ],
      },
    ],
    [
      "inactive institution",
      {
        ...institutionActor,
        memberships: [
          {
            ...requiredValue(institutionActor.memberships[0]),
            institutionStatus: "inactive" as const,
          },
        ],
      },
    ],
  ])("rejects a %s", (_label, actor) => {
    expect(() =>
      createInstitutionManagementContext(
        {
          actor,
          membership: activeMembership,
        },
        "alpha",
      ),
    ).toThrow();
  });

  it("rejects a route slug that differs from the verified membership", () => {
    expect(() =>
      createInstitutionManagementContext(
        { actor: institutionActor, membership: activeMembership },
        "beta",
      ),
    ).toThrow("institution slug does not match verified membership");
  });

  it("rejects a browser-shaped context that was not created on the server", () => {
    const browserContext = {
      kind: "platform_admin",
      actorId: "90000000-0000-4000-8000-000000000099",
      createScope: { kind: "platform" },
    } as unknown as ManagementActorContext;

    expect(isTrustedManagementActorContext(browserContext)).toBe(false);
    expect(canManageOwner(browserContext, foreignOwner)).toBe(false);
    expect(() => resolveResourceOwnerFilter(browserContext)).toThrow(
      "management authorization context invalid",
    );
  });
});

describe("management owner helpers", () => {
  it("derives a collection filter from the verified management context", () => {
    const platform = createPlatformManagementContext(platformActor);
    const institution = createInstitutionManagementContext(
      { actor: institutionActor, membership: activeMembership },
      "alpha",
    );

    expect(resolveResourceOwnerFilter(platform)).toEqual({ kind: "all" });
    expect(resolveResourceOwnerFilter(institution)).toEqual({
      kind: "institution",
      institutionId: INSTITUTION_ID,
    });
  });

  it("resolves the trusted target scope from the management context", () => {
    const platform = createPlatformManagementContext(platformActor);
    const institution = createInstitutionManagementContext(
      { actor: institutionActor, membership: activeMembership },
      "alpha",
    );

    expect(resolveTargetOwner(platform)).toEqual({ kind: "platform" });
    expect(resolveTargetOwner(institution)).toEqual({
      kind: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "alpha",
    });
  });

  it("allows platform management to manage either owner", () => {
    const platform = createPlatformManagementContext(platformActor);

    expect(canManageOwner(platform, institutionOwner)).toBe(true);
    expect(
      canManageOwner(platform, {
        ownerScope: "platform",
        institutionId: null,
        institutionSlug: null,
        institutionName: null,
        institutionStatus: null,
      }),
    ).toBe(true);
  });

  it("resolves only the institution admin's own target owner", () => {
    const institution = createInstitutionManagementContext(
      { actor: institutionActor, membership: activeMembership },
      "alpha",
    );

    expect(canManageOwner(institution, institutionOwner)).toBe(true);
    expect(resolveTargetOwner(institution, institutionOwner)).toEqual(institutionOwner);
    expect(canManageOwner(institution, foreignOwner)).toBe(false);
    expect(resolveTargetOwner(institution, foreignOwner)).toBeNull();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
