"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createWorkspaceKnowledgeRouteContext,
  knowledgeScrapeHref,
  type KnowledgeRouteContext,
} from "./knowledge-route-context";

const workspaceTabs = [
  { id: "sources", label: "Basis Pengetahuan" },
  { id: "web-scraping", label: "Pengambilan Web" },
] as const;

const platformTabs = [
  { id: "sources", label: "Knowledge Items" },
  { id: "web-scraping", label: "Scrape Jobs" },
] as const;

export function KnowledgeNavigation({
  institutionSlug,
  routeContext,
  active,
}: {
  institutionSlug?: string | undefined;
  routeContext?: KnowledgeRouteContext | undefined;
  active?: "sources" | "web-scraping" | undefined;
}) {
  const context = routeContext ?? createWorkspaceKnowledgeRouteContext(institutionSlug ?? "");
  const pathname = usePathname();
  const scrapePath = knowledgeScrapeHref(context);
  const workspacePortal = context.portal === "workspace";
  const tabs = workspacePortal ? workspaceTabs : platformTabs;
  const resolvedActive =
    active ??
    (pathname === scrapePath || pathname.startsWith(`${scrapePath}/`) ? "web-scraping" : "sources");
  return (
    <nav
      aria-label={workspacePortal ? "Navigasi Basis Pengetahuan" : "Navigasi Knowledge"}
      className={
        workspacePortal
          ? "management-frame--wide management-tabs mb-6"
          : "management-frame--wide mb-6 flex gap-0 border-b border-border"
      }
    >
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.id === "sources" ? context.basePath : knowledgeScrapeHref(context)}
          className={
            workspacePortal
              ? `management-tab ${
                  resolvedActive === tab.id ? "management-tab--selected" : "management-tab--default"
                }`
              : `-mb-px flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
                  resolvedActive === tab.id
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`
          }
          aria-current={resolvedActive === tab.id ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
