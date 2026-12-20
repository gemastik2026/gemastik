import "server-only";

import type { AuthorizedInstitutionAdmin } from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type ManagementActorContext,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import type { KnowledgeRouteDescriptor } from "./types";

type KnowledgePortal = "platform" | "workspace";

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
