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

const platformRouteLabels: Record<string, string> = {
  platform: "Ringkasan",
  skills: "Skills",
  health: "Kesehatan",
  institutions: "Instansi",
  workspace: "Workspace",
  knowledge: "Knowledge",
  jobs: "Jobs",
  "web-scraping": "Scrape Jobs",
  mcp: "Integrasi MCP",
  audit: "Audit",
  new: "Baru",
};

const workspaceRouteLabels: Record<string, string> = {
  ...platformRouteLabels,
  skills: "Katalog Skill",
  knowledge: "Basis Pengetahuan",
  "web-scraping": "Pengambilan Web",
};

export function ManagementBreadcrumbs({
  institution,
}: {
  institution?: { slug: string; name: string } | undefined;
}) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const routeLabels = institution ? workspaceRouteLabels : platformRouteLabels;
  const crumbs =
    segments[0] === "workspace" && institution
      ? [
          { href: `/workspace/${institution.slug}`, label: institution.name },
          ...segments.slice(2).map((segment, index) => ({
            href: `/workspace/${institution.slug}/${segments.slice(2, index + 3).join("/")}`,
            label: /^[0-9a-f-]{36}$/i.test(segment)
              ? "Detail"
              : (routeLabels[segment] ?? decodeURIComponent(segment)),
          })),
        ]
      : segments[0] === "platform"
        ? [
            { href: "/platform", label: "Ringkasan" },
            ...segments.slice(1).flatMap((segment, index) => {
              const position = index + 1;
              const prev = segments[position - 1];
              if (segment === "files" || prev === "files") return [];
              const href = `/${segments.slice(0, position + 1).join("/")}`;
              if (/^[0-9a-f-]{36}$/i.test(segment)) {
                return [{ href, label: prev === "institutions" ? "Detail instansi" : "Detail" }];
              }
              return [{ href, label: routeLabels[segment] ?? decodeURIComponent(segment) }];
            }),
          ]
        : [];
  return (
    <Breadcrumb aria-label="Breadcrumb">
      <BreadcrumbList>
        {crumbs.map((crumb, index) => {
          const current = index === crumbs.length - 1;
          return (
            <span className="contents" key={crumb.href}>
              <BreadcrumbItem>
                {current ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {!current ? <BreadcrumbSeparator /> : null}
            </span>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
