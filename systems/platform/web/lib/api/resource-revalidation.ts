import { revalidatePath } from "next/cache";
import { resourceRevalidationPaths, type ResourcePortalDomain } from "@/lib/resources/cache";
import type { ResourceScope } from "@/lib/resources/scope";
import { resourceScopeFromOwner } from "@/lib/resources/scope";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import {
  loadKnowledgeSpaceForResource,
  type KnowledgeAuthorizationContext,
  type KnowledgeSpace,
} from "@/lib/knowledge/context";

/** Revalidates the Platform collection/detail and, for an institution-owned
 * resource, the actual owner's workspace collection/detail after a mutation.
 * Used by API route handlers so both portals refresh from the same owner.
 * Revalidation is best-effort: it never fails the mutation response when the
 * Next.js cache store is unavailable (e.g. outside a request scope). */
export function revalidateResourcePortals(input: {
  domain: ResourcePortalDomain;
  scope: ResourceScope;
  resourceId?: string;
}) {
  for (const path of resourceRevalidationPaths(input)) {
    try {
      revalidatePath(path);
    } catch {
      // Cache store unavailable (test/static context); skip, never fail.
    }
  }
}

/** Revalidates both portals for a resolved resource owner, falling back to
 * Platform-only paths when the owner is incomplete or missing. */
export function revalidateResourcePortalsFromOwner(input: {
  domain: ResourcePortalDomain;
  owner: ResourceOwnerSummary | null | undefined;
  resourceId?: string;
}) {
  const scope = input.owner ? resourceScopeFromOwner(input.owner) : null;
  revalidateResourcePortals({
    domain: input.domain,
    scope: scope ?? { kind: "platform" },
    resourceId: input.resourceId,
  });
}

function knowledgeSpaceScope(space: KnowledgeSpace): ResourceScope {
  if (space.ownerScope === "platform") return { kind: "platform" };
  if (!space.institutionId || !space.institutionSlug) {
    throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  }
  return {
    kind: "institution",
    institutionId: space.institutionId,
    institutionSlug: space.institutionSlug,
  };
}

/** Resolves the actual owner Space of a Knowledge source and revalidates the
 * Platform collection/detail plus, for an institution-owned source, the actual
 * owner's workspace collection/detail. */
export async function revalidateKnowledgeSourcePortals(
  context: KnowledgeAuthorizationContext,
  sourceId: string,
) {
  let scope: ResourceScope =
    context.management.kind === "institution_admin"
      ? context.management.scope
      : { kind: "platform" };
  try {
    scope = knowledgeSpaceScope(await loadKnowledgeSpaceForResource({ context, sourceId }));
  } catch {
    // Source not resolvable (deleted/foreign); keep the context scope.
  }
  revalidateResourcePortals({ domain: "knowledge", scope, resourceId: sourceId });
}
