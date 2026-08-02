import "server-only";

import {
  authorizePlatform,
} from "@/lib/auth/authorization";
import type { AuthorizedInstitutionAdmin } from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import type { KnowledgeRouteDescriptor } from "./types";
import { sourceIdSchema } from "./schema";

export const GLOBAL_KNOWLEDGE_SPACE_ID = "global" as const;

export type KnowledgePortal = "platform" | "workspace";

export type KnowledgeAuthorizationContext = {
  actorId: string;
  portal: KnowledgePortal;
  spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
  contextInstitutionId: string | null;
  contextInstitutionSlug: string | null;
};

const trustedKnowledgeContexts = new WeakSet<KnowledgeAuthorizationContext>();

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
  return typeof context === "object"
    && context !== null
    && trustedKnowledgeContexts.has(context as KnowledgeAuthorizationContext);
}

export function createPlatformKnowledgeContext(
  actor: VerifiedActor,
): KnowledgeAuthorizationContext {
  const authorized = authorizePlatform(actor);
  return trustedKnowledgeContext({
    actorId: authorized.id,
    portal: "platform",
    spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
    contextInstitutionId: null,
    contextInstitutionSlug: null,
  });
}

export function createWorkspaceKnowledgeContext(
  authorized: AuthorizedInstitutionAdmin,
  institutionSlug: string,
): KnowledgeAuthorizationContext {
  if (authorized.membership.institutionSlug !== institutionSlug) {
    throw new Error("institution slug does not match verified membership");
  }

  return trustedKnowledgeContext({
    actorId: authorized.actor.id,
    portal: "workspace",
    spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
    contextInstitutionId: authorized.membership.institutionId,
    contextInstitutionSlug: authorized.membership.institutionSlug,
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
  return trustedKnowledgeContext({
    actorId: input.actorId,
    portal: "workspace",
    spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
    contextInstitutionId: sourceIdSchema.parse(input.institutionId),
    contextInstitutionSlug: input.institutionSlug,
  });
}

/**
 * Bridges the remaining institution-scoped service callers to a context that
 * is derived from the current server session, never from their input claims.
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
