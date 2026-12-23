import { scopeBasePath, type ResourceOwnerScope, type ResourceScope } from "./scope";

export type ResourcePortalDomain = "skills" | "mcp" | "knowledge" | "scraping";

function domainBasePath(domain: ResourcePortalDomain, institutionSlug: string | null): string {
  switch (domain) {
    case "skills":
      return institutionSlug ? `/workspace/${institutionSlug}/skills` : "/platform/skills";
    case "mcp":
      return institutionSlug ? `/workspace/${institutionSlug}/mcp` : "/platform/mcp";
    case "knowledge":
      return institutionSlug ? `/workspace/${institutionSlug}/knowledge` : "/platform/knowledge";
    case "scraping":
      return institutionSlug
        ? `/workspace/${institutionSlug}/knowledge/web-scraping`
        : "/platform/knowledge/web-scraping";
  }
}

export function resourceCacheTags(input: {
  domain: ResourcePortalDomain;
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
  resourceId?: string | undefined;
}): string[] {
  const tags = [`${input.domain}:platform`];
  if (input.ownerScope === "institution") {
    if (!input.institutionId) throw new Error("RESOURCE_OWNER_MISSING");
    tags.push(`${input.domain}:institution:${input.institutionId}`);
  }
  if (input.resourceId) {
    const ownerTag = tags.at(-1);
    if (!ownerTag) throw new Error("RESOURCE_TAG_MISSING");
    tags.push(`${ownerTag}:resource:${input.resourceId}`);
  }
  return tags;
}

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

export function resourcePortalBasePath(
  domain: ResourcePortalDomain,
  institutionSlug: string | null,
): string {
  return domainBasePath(domain, institutionSlug);
}

export function resourceDetailPath(
  basePath: string,
  domain: ResourcePortalDomain,
  resourceId: string,
): string {
  return domain === "scraping" ? `${basePath}/jobs/${resourceId}` : `${basePath}/${resourceId}`;
}

export function resourceRevalidationPaths(input: {
  domain: ResourcePortalDomain;
  scope: ResourceScope;
  resourceId?: string | undefined;
}): string[] {
  const platform = resourcePortalBasePath(input.domain, null);
  const paths = [platform];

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
