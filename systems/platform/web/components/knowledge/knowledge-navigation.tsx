"use client";

import Link from "next/link";

const tabs = [
  { id: "sources", label: "Knowledge Items", href: (slug: string) => `/workspace/${slug}/knowledge` },
  { id: "web-scraping", label: "Scrape Jobs", href: (slug: string) => `/workspace/${slug}/knowledge/web-scraping` },
] as const;

export function KnowledgeNavigation({ institutionSlug, active }: {
  institutionSlug: string;
  active: "sources" | "web-scraping";
}) {
  return <nav aria-label="Navigasi Knowledge" className="management-frame--wide mb-6 flex gap-0 border-b border-border">
    {tabs.map((tab) => <Link
      key={tab.id}
      href={tab.href(institutionSlug)}
      className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
        active === tab.id
          ? "border-primary text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
      aria-current={active === tab.id ? "page" : undefined}
    >{tab.label}</Link>)}
  </nav>;
}
