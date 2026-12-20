export type KnowledgeRouteContext = {
  portal: "platform" | "workspace";
  basePath: string;
  apiBasePath: string;
  institutionSlug?: string | undefined;
};

export function createPlatformKnowledgeRouteContext(): KnowledgeRouteContext {
  return {
    portal: "platform",
    basePath: "/platform/knowledge",
    apiBasePath: "/api/platform/knowledge",
  };
}

export function createWorkspaceKnowledgeRouteContext(
  institutionSlug: string,
): KnowledgeRouteContext {
  return {
    portal: "workspace",
    basePath: `/workspace/${encodeURIComponent(institutionSlug)}/knowledge`,
    apiBasePath: `/api/workspaces/${encodeURIComponent(institutionSlug)}/knowledge`,
    institutionSlug,
  };
}

export function knowledgeSourceHref(context: KnowledgeRouteContext, sourceId: string): string {
  return `${context.basePath}/${encodeURIComponent(sourceId)}`;
}

export function knowledgeReviewHref(context: KnowledgeRouteContext, sourceId: string): string {
  return `${knowledgeSourceHref(context, sourceId)}/review`;
}

export function knowledgeScrapeHref(context: KnowledgeRouteContext): string {
  return `${context.basePath}/web-scraping`;
}
