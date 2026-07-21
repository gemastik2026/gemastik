"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";

type AdminShellProps = {
  scope: "platform" | "workspace";
  institutionSlug?: string;
  actorName: string;
  children: ReactNode;
};

const platformItems = [
  { label: "Instansi", path: "/platform" },
  { label: "Kesehatan", path: "/platform/health" },
] as const;

const workspaceItems = [
  { label: "Ringkasan", path: "" },
  { label: "Agent & Skill", path: "/agent" },
  { label: "Knowledge", path: "/knowledge" },
  { label: "Integrasi MCP", path: "/mcp" },
  { label: "Sandbox", path: "/sandbox" },
  { label: "Versi", path: "/versions" },
  { label: "Audit", path: "/audit" },
] as const;

export function AdminShell({
  scope,
  institutionSlug,
  actorName,
  children,
}: AdminShellProps) {
  if (scope === "workspace" && !institutionSlug) {
    throw new Error("institutionSlug wajib untuk workspace");
  }
  const items = scope === "platform" ? platformItems : workspaceItems;
  const base = scope === "platform" ? "" : `/workspace/${institutionSlug}`;

  return (
    <div className="management-theme">
      <SidebarProvider>
        <Sidebar collapsible="offcanvas">
          <SidebarHeader>
            <strong>Gov-Agent</strong>
            <span>{scope === "platform" ? "Platform" : institutionSlug}</span>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Manajemen</SidebarGroupLabel>
              <SidebarGroupContent>
                <nav
                  aria-label={
                    scope === "platform"
                      ? "Navigasi platform"
                      : "Navigasi workspace"
                  }
                >
                  <SidebarMenu>
                    {items.map((item) => (
                      <SidebarMenuItem key={item.label}>
                        <SidebarMenuButton
                          render={<Link href={`${base}${item.path}`} />}
                        >
                          {item.label}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </nav>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>{actorName}</SidebarFooter>
        </Sidebar>
        <SidebarInset>
          <header className="management-mobile-header">
            <SidebarTrigger aria-label="Buka navigasi" />
            <strong>Gov-Agent</strong>
          </header>
          <div className="management-canvas">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}
