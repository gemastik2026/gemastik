"use client";

import Link from "next/link";

const tabs = [
  { id: "configurations", label: "Configurations", href: (slug: string) => `/workspace/${slug}/knowledge/web-scraping` },
  { id: "runs", label: "Runs", href: (slug: string) => `/workspace/${slug}/knowledge/web-scraping/runs` },
  { id: "results", label: "Results", href: (slug: string) => `/workspace/${slug}/knowledge/web-scraping/results` },
] as const;

export function ScrapingTabs({ institutionSlug, active }: {
  institutionSlug: string;
  active: "configurations" | "runs" | "results";
}) {
  return <nav aria-label="Navigasi Web Scraping" className="mb-6 flex gap-0 border-b border-border">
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
