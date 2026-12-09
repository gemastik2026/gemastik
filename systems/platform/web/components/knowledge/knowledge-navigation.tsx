"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createWorkspaceKnowledgeRouteContext,
  knowledgeScrapeHref,
  type KnowledgeRouteContext,
} from "./knowledge-route-context";

const tabs = [
  { id: "sources", label: "Knowledge Items" },
  { id: "web-scraping", label: "Scrape Jobs" },
] as const;

export function KnowledgeNavigation({
  institutionSlug,
  routeContext,
  active,
}: {
  institutionSlug?: string;
  routeContext?: KnowledgeRouteContext;
  active?: "sources" | "web-scraping";
}) {
  const context = routeContext ?? createWorkspaceKnowledgeRouteContext(institutionSlug ?? "");
  const pathname = usePathname();
  const scrapePath = knowledgeScrapeHref(context);
  const resolvedActive =
    active ??
    (pathname === scrapePath || pathname.startsWith(`${scrapePath}/`) ? "web-scraping" : "sources");
  return (
    <nav
      aria-label="Navigasi Knowledge"
      className="management-frame--wide mb-6 flex gap-0 border-b border-border"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.id === "sources" ? context.basePath : knowledgeScrapeHref(context)}
          className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
            resolvedActive === tab.id
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          aria-current={resolvedActive === tab.id ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
