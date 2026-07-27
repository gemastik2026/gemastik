"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import {
  Activity, Bot, Boxes, CircleHelp, Database, FlaskConical,
  HeartPulse, Home, Landmark, PlugZap, ScrollText,
} from "lucide-react";
import { AccountMenu } from "@/components/admin/account-menu";
import { ManagementBreadcrumbs } from "@/components/admin/breadcrumbs";
import { WorkspaceSwitcher, type WorkspaceOption } from "@/components/admin/workspace-switcher";
import { KnowledgeNavigation } from "@/components/knowledge/knowledge-navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent,
  SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton,
  SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";

type NavigationItem = { label: string; href: string; icon: ComponentType<{ className?: string } & { "aria-hidden"?: boolean | "true" }> };
type AdminShellProps = {
  scope: "platform" | "workspace";
  actor: { name: string; email: string };
  institution?: WorkspaceOption;
  workspaces?: WorkspaceOption[];
  children: ReactNode;
};

function navigation(scope: AdminShellProps["scope"], slug?: string): NavigationItem[] {
  if (scope === "platform") return [
    { label: "Instansi", href: "/platform", icon: Landmark },
    { label: "Skills", href: "/platform/skills", icon: Bot },
    { label: "Integrasi MCP", href: "/platform/mcp", icon: PlugZap },
    { label: "Kesehatan", href: "/platform/health", icon: HeartPulse },
  ];
  const base = `/workspace/${slug}`;
  return [
    { label: "Ringkasan", href: base, icon: Home },
    { label: "Skills", href: `${base}/agent`, icon: Bot },
    { label: "Knowledge", href: `${base}/knowledge`, icon: Database },
    { label: "Integrasi MCP", href: `${base}/mcp`, icon: PlugZap },
    { label: "Sandbox", href: `${base}/sandbox`, icon: FlaskConical },
    { label: "Audit", href: `${base}/audit`, icon: ScrollText },
  ];
}

function ShellLink({ item, active }: { item: NavigationItem; active: boolean }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const Icon = item.icon;
  return <SidebarMenuItem>
    <SidebarMenuButton isActive={active} render={<Link href={item.href} aria-current={active ? "page" : undefined} onClick={() => { if (isMobile) setOpenMobile(false); }} />}>
      <Icon aria-hidden="true" />
      <span>{item.label}</span>
    </SidebarMenuButton>
  </SidebarMenuItem>;
}

export function AdminShell({ scope, actor, institution, workspaces = [], children }: AdminShellProps) {
  if (scope === "workspace" && !institution) throw new Error("Metadata instansi wajib untuk workspace.");
  const pathname = usePathname();
  const items = navigation(scope, institution?.slug);
  const activeHref = items
    .filter((item) => pathname === item.href || (item.href !== `/workspace/${institution?.slug}` && pathname.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return <div className="management-theme">
    <a className="management-skip-link" href="#management-content">Lewati ke konten utama</a>
    <SidebarProvider>
      <Sidebar collapsible="offcanvas">
        <SidebarHeader className="gap-4 border-b border-sidebar-border p-4">
          <Link href={scope === "platform" ? "/platform" : `/workspace/${institution!.slug}`} className="flex min-w-0 items-center gap-3">
            <span className={`management-institution-mark${scope === "platform" ? " management-institution-mark--platform" : ""}`}>
              {scope === "workspace" && institution!.logoUrl ? (
                <img src={institution!.logoUrl} alt={`Logo ${institution!.name}`} />
              ) : <Activity aria-hidden="true" />}
            </span>
            <span className="min-w-0"><strong className="block truncate">Gov-Agent</strong><span className="block truncate text-xs text-muted-foreground">{scope === "platform" ? "Platform" : institution!.name}</span></span>
          </Link>
          {scope === "workspace" ? <WorkspaceSwitcher currentSlug={institution!.slug} workspaces={workspaces} /> : null}
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Manajemen</SidebarGroupLabel>
            <SidebarGroupContent><nav aria-label={scope === "platform" ? "Navigasi platform" : "Navigasi workspace"}><SidebarMenu>
              {items.map((item) => <ShellLink key={item.href} item={item} active={item.href === activeHref} />)}
            </SidebarMenu></nav></SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <SidebarInset id="management-content" tabIndex={-1}>
        <header className="flex min-h-[72px] items-center gap-3 border-b border-border px-4 md:px-8">
          <SidebarTrigger aria-label="Buka navigasi" />
          <div className="min-w-0 flex-1"><ManagementBreadcrumbs institution={institution} /></div>
          <Dialog>
            <DialogTrigger render={<Button variant="ghost" aria-label="Bantuan" />}><CircleHelp aria-hidden="true" /><span className="hidden md:inline">Bantuan</span></DialogTrigger>
            <DialogContent><DialogHeader><DialogTitle>Bantuan manajemen</DialogTitle><DialogDescription>Gunakan navigasi kontekstual untuk berpindah area. Status gagal dan tidak pasti selalu menyertakan tindakan recovery; hubungi Platform Admin jika akses workspace terblokir.</DialogDescription></DialogHeader></DialogContent>
          </Dialog>
          <AccountMenu actor={actor} />
        </header>
        {scope === "workspace" && pathname.startsWith(`/workspace/${institution!.slug}/knowledge`) ? <KnowledgeNavigation
          institutionSlug={institution!.slug}
          active={pathname.startsWith(`/workspace/${institution!.slug}/knowledge/web-scraping`) ? "web-scraping" : "sources"}
        /> : null}
        <div className="management-canvas">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  </div>;
}
