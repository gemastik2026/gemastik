"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

const routeLabels: Record<string, string> = {
  platform: "Instansi",
  health: "Kesehatan",
  institutions: "Instansi",
  workspace: "Workspace",
  agent: "Agent & Skill",
  knowledge: "Knowledge",
  "web-scraping": "Web Scraping",
  mcp: "Integrasi MCP",
  sandbox: "Sandbox",
  versions: "Versi",
  audit: "Audit",
};

export function ManagementBreadcrumbs({ institution }: { institution?: { slug: string; name: string } }) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments[0] === "workspace" && institution
    ? [
        { href: `/workspace/${institution.slug}`, label: institution.name },
        ...segments.slice(2).map((segment, index) => ({
          href: `/workspace/${institution.slug}/${segments.slice(2, index + 3).join("/")}`,
          label: /^[0-9a-f-]{36}$/i.test(segment) ? "Detail" : routeLabels[segment] ?? decodeURIComponent(segment),
        })),
      ]
    : segments[0] === "platform"
      ? [
          { href: "/platform", label: "Instansi" },
          ...segments.slice(1).filter((segment) => segment !== "institutions").map((segment) => ({
            href: segment === "health" ? "/platform/health" : `/platform/institutions/${segment}`,
            label: /^[0-9a-f-]{36}$/i.test(segment) ? "Detail instansi" : routeLabels[segment] ?? decodeURIComponent(segment),
          })),
        ]
      : [];
  return <Breadcrumb aria-label="Breadcrumb">
    <BreadcrumbList>{crumbs.map((crumb, index) => {
      const current = index === crumbs.length - 1;
      return <span className="contents" key={crumb.href}>
        <BreadcrumbItem>{current
          ? <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
          : <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>}
        </BreadcrumbItem>
        {!current ? <BreadcrumbSeparator /> : null}
      </span>;
    })}</BreadcrumbList>
  </Breadcrumb>;
}
