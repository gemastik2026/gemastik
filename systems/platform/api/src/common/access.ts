import type {
  Membership,
  RequestActor,
  UserActor,
} from "./actor";
import { AppError } from "./errors";

export function requireUser(actor: RequestActor | undefined): UserActor {
  if (!actor || actor.kind !== "user") {
    throw new AppError(401, "UNAUTHENTICATED");
  }
  if (actor.disabled) throw new AppError(403, "ACCOUNT_DISABLED");
  return actor;
}

export function requirePlatformAdmin(actor: RequestActor | undefined): UserActor {
  const user = requireUser(actor);
  if (user.globalRole !== "platform_admin") {
    throw new AppError(403, "PLATFORM_ADMIN_REQUIRED");
  }
  return user;
}

export function requireWorkspace(
  actor: RequestActor | undefined,
  slug: string,
): { user: UserActor; membership: Membership } {
  const user = requireUser(actor);
  const active = user.memberships.filter(
    (item) => item.membershipStatus === "active",
  );
  if (active.length > 1) {
    throw new AppError(409, "SINGLE_ACTIVE_MEMBERSHIP_REQUIRED");
  }
  const membership = user.memberships.find(
    (item) => item.institutionSlug === slug,
  );
  if (!membership) throw new AppError(403, "INSTITUTION_MEMBERSHIP_REQUIRED");
  if (membership.institutionStatus !== "active") {
    throw new AppError(403, "INSTITUTION_INACTIVE");
  }
  if (membership.membershipStatus !== "active") {
    throw new AppError(403, "MEMBERSHIP_INACTIVE");
  }
  return { user, membership };
}

export function requireInstitutionAdmin(
  actor: RequestActor | undefined,
  slug: string,
): { user: UserActor; membership: Membership } {
  const result = requireWorkspace(actor, slug);
  if (result.membership.role !== "institution_admin") {
    throw new AppError(403, "INSTITUTION_ADMIN_REQUIRED");
  }
  return result;
}
