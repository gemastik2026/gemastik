"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const tabs = [
  { id: "connections", label: "Koneksi" },
  { id: "catalog", label: "Katalog Skill" },
] as const;

export function McpTabs({ institutionSlug }: { institutionSlug: string }) {
  const pathname = usePathname();
  const base = `/workspace/${institutionSlug}`;
  const connectionsPath = `${base}/mcp`;
  const catalogPath = `${base}/skills`;
  const active =
    pathname === catalogPath || pathname.startsWith(`${catalogPath}/`) ? "catalog" : "connections";
  return (
    <nav aria-label="Navigasi Integrasi MCP" className="management-frame--wide management-tabs">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.id === "connections" ? connectionsPath : catalogPath}
          className={`management-tab ${
            active === tab.id ? "management-tab--selected" : "management-tab--default"
          }`}
          aria-current={active === tab.id ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
