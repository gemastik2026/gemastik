import "server-only";

import type { AuthorizedInstitutionAdmin } from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type ManagementActorContext,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import { sourceIdSchema } from "./schema";
import type { KnowledgeRouteDescriptor } from "./types";

export type KnowledgePortal = "platform" | "workspace";

export type KnowledgeSpace = {
  id: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  institutionSlug: string | null;
  institutionName: string | null;
  institutionStatus: "active" | "inactive" | null;
};

export type KnowledgeAuthorizationContext = {
  actorId: string;
  portal: KnowledgePortal;
  management: ManagementActorContext;
  contextInstitutionId: string | null;
  contextInstitutionSlug: string | null;
};

const trustedKnowledgeContexts = new WeakSet<object>();

function trustedKnowledgeContext(
  context: KnowledgeAuthorizationContext,
): KnowledgeAuthorizationContext {
  const trusted = Object.freeze(context);
  trustedKnowledgeContexts.add(trusted);
  return trusted;
}

export function isTrustedKnowledgeAuthorizationContext(
  context: unknown,
): context is KnowledgeAuthorizationContext {
  return typeof context === "object" && context !== null && trustedKnowledgeContexts.has(context);
}

export function createPlatformKnowledgeContext(
  actor: VerifiedActor,
  targetScope: ResourceScope = { kind: "platform" },
): KnowledgeAuthorizationContext {
  const management = createPlatformManagementContext(actor);
  const target = targetScope.kind === "institution" ? targetScope : null;
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "platform",
    management,
    contextInstitutionId: target?.institutionId ?? null,
    contextInstitutionSlug: target?.institutionSlug ?? null,
  });
}

/** Creates a Platform context whose target was resolved by the server-only
 * owner-target resolver. Keeping this named adapter makes cross-owner creates
 * explicit at every route boundary. */
export function createPlatformKnowledgeContextForTarget(
  actor: VerifiedActor,
  targetScope: ResourceScope,
): KnowledgeAuthorizationContext {
  return createPlatformKnowledgeContext(actor, targetScope);
}

export function createWorkspaceKnowledgeContext(
  authorized: AuthorizedInstitutionAdmin,
  institutionSlug: string,
): KnowledgeAuthorizationContext {
  const management = createInstitutionManagementContext(authorized, institutionSlug);
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "workspace",
    management,
    contextInstitutionId: management.scope.institutionId,
    contextInstitutionSlug: management.scope.institutionSlug,
  });
}

/** Service-role bootstrap seam. Callers must already have verified the actor
 * and institution through the bootstrap workflow; it is not exposed to
 * browser/API request adapters. */
export function createSystemKnowledgeContext(input: {
  actorId: string;
  institutionId: string;
  institutionSlug: string;
}): KnowledgeAuthorizationContext {
  const actorId = sourceIdSchema.parse(input.actorId);
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const management = createInstitutionManagementContext(
    {
      actor: {
        id: actorId,
        email: "",
        displayName: null,
        globalRole: null,
        disabled: false,
        memberships: [
          {
            institutionId,
            institutionSlug: input.institutionSlug,
            institutionName: "",
            institutionLogoUrl: "",
            institutionStatus: "active",
            membershipStatus: "active",
            role: "institution_admin",
          },
        ],
      },
      membership: {
        institutionId,
        institutionSlug: input.institutionSlug,
        institutionName: "",
        institutionLogoUrl: "",
        institutionStatus: "active",
        membershipStatus: "active",
        role: "institution_admin",
      },
    },
    input.institutionSlug,
  );
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "workspace",
    management,
    contextInstitutionId: management.scope.institutionId,
    contextInstitutionSlug: management.scope.institutionSlug,
  });
}

/**
 * Bridges server actions to the API paths that perform the actual operation.
 * The context is derived from the verified session, never from input claims.
 */
export function createKnowledgeRouteDescriptor(
  context: KnowledgeAuthorizationContext,
): KnowledgeRouteDescriptor {
  if (context.portal === "platform") {
    return {
      portal: "platform",
      basePath: "/platform/knowledge",
      apiBasePath: "/api/platform/knowledge",
      contextInstitutionSlug: null,
    };
  }

  if (!context.contextInstitutionSlug) {
    throw new Error("workspace Knowledge context requires an institution slug");
  }

  return {
    portal: "workspace",
    basePath: `/workspace/${context.contextInstitutionSlug}/knowledge`,
    apiBasePath: `/api/workspaces/${context.contextInstitutionSlug}/knowledge`,
    contextInstitutionSlug: context.contextInstitutionSlug,
  };
}

/** Compares a target Space with the trusted management context. Platform may
 * manage either owner; an institution admin may manage only its own Space. */
export function canManageKnowledgeSpace(
  context: KnowledgeAuthorizationContext,
  space: KnowledgeSpace,
): boolean {
  if (!isTrustedKnowledgeAuthorizationContext(context)) return false;
  return (
    context.management.kind === "platform_admin" ||
    (space.ownerScope === "institution" &&
      space.institutionId === context.management.scope.institutionId)
  );
}

/** Storage owner prefix for a Space. There is no global prefix or fallback. */
export function knowledgeOwnerPrefix(space: KnowledgeSpace): string {
  if (space.ownerScope === "platform") return "platform";
  if (!space.institutionId) throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  return space.institutionId;
}

export function knowledgeStoragePath(
  space: KnowledgeSpace,
  sourceId: string,
  suffix: string,
): string {
  return knowledgeOwnerPrefix(space) + "/" + sourceId + "/" + suffix;
}
