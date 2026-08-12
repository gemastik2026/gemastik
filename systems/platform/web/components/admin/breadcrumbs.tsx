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
  skills: "Skills",
  health: "Kesehatan",
  institutions: "Instansi",
  workspace: "Workspace",
  knowledge: "Knowledge",
  jobs: "Jobs",
  "web-scraping": "Scrape Jobs",
  mcp: "Integrasi MCP",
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
          ...segments.slice(1).filter((segment) => segment !== "institutions").map((segment, _index, arr) => {
            const prev = arr[_index - 1];
            if (prev === "skills" || (prev === "files" && arr[_index - 2] === "skills")) {
              return null;
            }
            if (segment === "health") {
              return { href: "/platform/health", label: routeLabels[segment] ?? decodeURIComponent(segment) };
            }
            if (segment === "skills") {
              return { href: "/platform/skills", label: routeLabels[segment] ?? decodeURIComponent(segment) };
            }
            if (segment === "files") {
              return null;
            }
            if (/^[0-9a-f-]{36}$/i.test(segment)) {
              const isSkill = prev === "skills";
              return { href: `/platform/skills/${segment}`, label: isSkill ? "Detail" : "Detail instansi" };
            }
            if (segment === "mcp") {
              return { href: "/platform/mcp", label: routeLabels[segment] ?? decodeURIComponent(segment) };
            }
            if (segment === "audit") {
              return { href: "/platform/audit", label: routeLabels[segment] ?? decodeURIComponent(segment) };
            }
            return {
              href: `/platform/institutions/${segment}`,
              label: routeLabels[segment] ?? decodeURIComponent(segment),
            };
          }).filter(Boolean) as Array<{ href: string; label: string }>,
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
