import type { VerifiedActor, VerifiedMembership } from "./types";

export type InstitutionAdminMembership = VerifiedMembership & {
  role: "institution_admin";
};

export type AuthorizedInstitutionAdmin = {
  actor: VerifiedActor;
  membership: InstitutionAdminMembership;
};

export function authorizePlatform(actor: VerifiedActor) {
  if (actor.disabled || actor.globalRole !== "platform_admin") {
    throw new Error("platform_admin required");
  }
  return actor;
}

export function authorizeWorkspace(
  actor: VerifiedActor,
  slug: string,
): VerifiedMembership {
  if (actor.disabled) throw new Error("profile disabled");
  const activeMemberships = actor.memberships.filter(
    (item) => item.membershipStatus === "active",
  );
  if (activeMemberships.length > 1) {
    throw new Error("single active institution membership required");
  }
  const membership = actor.memberships.find(
    (item) => item.institutionSlug === slug,
  );
  if (!membership) throw new Error("institution membership required");
  if (membership.institutionStatus !== "active") {
    throw new Error("institution inactive");
  }
  if (membership.membershipStatus !== "active") {
    throw new Error("membership inactive");
  }
  return membership;
}

export function authorizeInstitutionAdmin(
  actor: VerifiedActor,
  slug: string,
): InstitutionAdminMembership {
  const membership = authorizeWorkspace(actor, slug);
  if (membership.role !== "institution_admin") {
    throw new Error("institution_admin required (institution admin required)");
  }
  return membership as InstitutionAdminMembership;
}
