import { scopeBasePath, type ResourceOwnerScope, type ResourceScope } from "./scope";

/** Portal domains that carry owner-scoped collections in the management UI. */
export type ResourcePortalDomain = "skills" | "mcp" | "knowledge" | "scraping";

const domainPaths: Record<ResourcePortalDomain, (institutionSlug: string | null) => string> = {
  skills: (institutionSlug) =>
    institutionSlug ? `/workspace/${institutionSlug}/skills` : "/platform/skills",
  mcp: (institutionSlug) =>
    institutionSlug ? `/workspace/${institutionSlug}/mcp` : "/platform/mcp",
  knowledge: (institutionSlug) =>
    institutionSlug ? `/workspace/${institutionSlug}/knowledge` : "/platform/knowledge",
  scraping: (institutionSlug) =>
    institutionSlug
      ? `/workspace/${institutionSlug}/knowledge/web-scraping`
      : "/platform/knowledge/web-scraping",
};

/** Cache tags for a resource in a management domain. The Platform collection
 * tag is always present because a Platform mutation revalidates both the
 * Platform collection and the actual target owner's workspace. */
export function resourceCacheTags(input: {
  domain: ResourcePortalDomain;
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
  resourceId?: string;
}): string[] {
  const tags = [`${input.domain}:platform`];
  if (input.ownerScope === "institution") {
    if (!input.institutionId) throw new Error("RESOURCE_OWNER_MISSING");
    tags.push(`${input.domain}:institution:${input.institutionId}`);
  }
  if (input.resourceId) {
    const ownerTag = tags[tags.length - 1];
    tags.push(`${ownerTag}:resource:${input.resourceId}`);
  }
  return tags;
}

/** Cache tags for the runtime's aggregated eligible resources (the single
 * global Agent's view). The Platform runtime scope is always present because
 * eligibility spans owners; an institution scope adds its institution tag. */
export function runtimeEligibilityCacheTags(input: {
  domain: ResourcePortalDomain;
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
}): string[] {
  const tags = [`${input.domain}:runtime:platform`];
  if (input.ownerScope === "institution" && input.institutionId) {
    tags.push(`${input.domain}:runtime:institution:${input.institutionId}`);
  }
  return tags;
}

/** Collection portal path for a domain and portal. A null institutionSlug
 * selects the Platform portal; a slug selects that institution's workspace. */
export function resourcePortalBasePath(
  domain: ResourcePortalDomain,
  institutionSlug: string | null,
): string {
  return domainPaths[domain](institutionSlug);
}

/** Detail path below a portal base path. Scrape jobs live under /jobs/. */
export function resourceDetailPath(
  basePath: string,
  domain: ResourcePortalDomain,
  resourceId: string,
): string {
  return domain === "scraping" ? `${basePath}/jobs/${resourceId}` : `${basePath}/${resourceId}`;
}

/** Portal paths to revalidate after a mutation. A mutation always revalidates
 * the Platform collection (and detail) and, for an institution-owned resource,
 * the actual owner's workspace collection (and detail). */
export function resourceRevalidationPaths(input: {
  domain: ResourcePortalDomain;
  scope: ResourceScope;
  resourceId?: string;
}): string[] {
  const platform = resourcePortalBasePath(input.domain, null);
  const paths = [platform];
  // The workspace/platform overview summarizes resource status, so a mutation
  // must invalidate the destination summary as well as the collection/detail.
  const overview = scopeBasePath(input.scope);
  if (!paths.includes(overview)) paths.push(overview);
  const workspace =
    input.scope.kind === "institution"
      ? resourcePortalBasePath(input.domain, input.scope.institutionSlug)
      : null;
  if (workspace) paths.push(workspace);
  if (input.resourceId) {
    paths.push(resourceDetailPath(platform, input.domain, input.resourceId));
    if (workspace) {
      paths.push(resourceDetailPath(workspace, input.domain, input.resourceId));
    }
  }
  return paths;
}
