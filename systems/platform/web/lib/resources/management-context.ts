import "server-only";

import { z } from "zod";
import {
  authorizeInstitutionAdmin,
  authorizePlatform,
  type AuthorizedInstitutionAdmin,
} from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import { readSearchParam, type SearchParamValue } from "@/lib/management/query";
import {
  institutionScope,
  type ResourceOwnerScope,
  type ResourceScope,
} from "@/lib/resources/scope";

export type ManagementActorContext =
  | {
      kind: "platform_admin";
      actorId: string;
      createScope: Extract<ResourceScope, { kind: "platform" }>;
    }
  | {
      kind: "institution_admin";
      actorId: string;
      scope: Extract<ResourceScope, { kind: "institution" }>;
    };

export type PlatformManagementActorContext = Extract<
  ManagementActorContext,
  { kind: "platform_admin" }
>;

export type InstitutionManagementActorContext = Extract<
  ManagementActorContext,
  { kind: "institution_admin" }
>;

export type ResourceOwnerSummary = {
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
  institutionSlug: string | null;
  institutionName: string | null;
  institutionStatus: "active" | "inactive" | null;
};

export type ResourceOwnerFilter =
  | { kind: "all" }
  | { kind: "platform" }
  | { kind: "institution"; institutionId: string };

const trustedManagementActorContexts = new WeakSet<object>();

function trustedManagementActorContext<T extends ManagementActorContext>(
  context: T,
): T {
  const trusted = Object.freeze(context);
  trustedManagementActorContexts.add(trusted);
  return trusted;
}

export function isTrustedManagementActorContext(
  context: unknown,
): context is ManagementActorContext {
  return typeof context === "object"
    && context !== null
    && trustedManagementActorContexts.has(context);
}

export const isTrustedManagementContext = isTrustedManagementActorContext;

export function createPlatformManagementContext(
  actor: VerifiedActor,
): PlatformManagementActorContext {
  const authorized = authorizePlatform(actor);
  const createScope = Object.freeze({ kind: "platform" as const });
  return trustedManagementActorContext({
    kind: "platform_admin",
    actorId: authorized.id,
    createScope,
  });
}

export function createInstitutionManagementContext(
  authorized: AuthorizedInstitutionAdmin,
  institutionSlug: string,
): InstitutionManagementActorContext {
  if (authorized.membership.institutionSlug !== institutionSlug) {
    throw new Error("institution slug does not match verified membership");
  }

  const membership = authorizeInstitutionAdmin(authorized.actor, institutionSlug);
  if (membership.institutionId !== authorized.membership.institutionId) {
    throw new Error("verified institution membership does not match authorization result");
  }

  const scope = Object.freeze(institutionScope({
    institutionId: membership.institutionId,
    institutionSlug: membership.institutionSlug,
  }));

  return trustedManagementActorContext({
    kind: "institution_admin",
    actorId: authorized.actor.id,
    scope,
  });
}

function assertTrustedManagementActorContext(
  context: ManagementActorContext,
): asserts context is ManagementActorContext {
  if (!isTrustedManagementActorContext(context)) {
    throw new Error("management authorization context invalid");
  }
}

export function canManageOwner(
  context: ManagementActorContext,
  owner: ResourceOwnerSummary,
): boolean {
  if (!isTrustedManagementActorContext(context)) return false;

  return context.kind === "platform_admin"
    || (
      owner.ownerScope === "institution"
      && owner.institutionId === context.scope.institutionId
    );
}

export function resolveResourceOwnerFilter(
  context: ManagementActorContext,
  _requestOwner?: unknown,
): ResourceOwnerFilter {
  assertTrustedManagementActorContext(context);

  return context.kind === "platform_admin"
    ? { kind: "all" }
    : { kind: "institution", institutionId: context.scope.institutionId };
}

export function resolveTargetOwner(
  context: ManagementActorContext,
): ResourceScope;
export function resolveTargetOwner(
  context: ManagementActorContext,
  owner: ResourceOwnerSummary,
): ResourceOwnerSummary | null;
export function resolveTargetOwner(
  context: ManagementActorContext,
  owner?: ResourceOwnerSummary,
): ResourceScope | ResourceOwnerSummary | null {
  if (!isTrustedManagementActorContext(context)) {
    if (owner === undefined) {
      throw new Error("management authorization context invalid");
    }
    return null;
  }

  if (owner === undefined) {
    return context.kind === "platform_admin"
      ? context.createScope
      : context.scope;
  }

  return canManageOwner(context, owner) ? owner : null;
}

/** Parses an owner filter from a browser query value. Only the allowed shapes
 * survive: All, Platform, or a concrete institution id. Any other value
 * degrades to All so a browser can never invent an owner. */
export function parseResourceOwnerFilter(value: SearchParamValue): ResourceOwnerFilter {
  const normalized = readSearchParam(value);
  if (!normalized || normalized === "all") return { kind: "all" };
  if (normalized === "platform") return { kind: "platform" };
  return z.uuid().safeParse(normalized).success
    ? { kind: "institution", institutionId: normalized }
    : { kind: "all" };
}
