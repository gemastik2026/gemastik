"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import {
  Activity,
  Bot,
  CircleHelp,
  Database,
  HeartPulse,
  Home,
  Landmark,
  PlugZap,
  ScrollText,
} from "lucide-react";
import { AccountMenu } from "@/components/admin/account-menu";
import { ManagementBreadcrumbs } from "@/components/admin/breadcrumbs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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
  useSidebar,
} from "@/components/ui/sidebar";

type WorkspaceOption = { slug: string; name: string; logoUrl?: string };
type NavigationItem = {
  label: string;
  href: string;
  icon: ComponentType<{ className?: string } & { "aria-hidden"?: boolean | "true" }>;
};
type AdminShellProps = {
  scope: "platform" | "workspace";
  actor: { name: string; email: string };
  institution?: WorkspaceOption;
  children: ReactNode;
};

function navigation(scope: AdminShellProps["scope"], slug?: string): NavigationItem[] {
  if (scope === "platform")
    return [
      { label: "Ringkasan", href: "/platform", icon: Home },
      { label: "Instansi", href: "/platform/institutions", icon: Landmark },
      { label: "Skills", href: "/platform/skills", icon: Bot },
      { label: "Knowledge", href: "/platform/knowledge", icon: Database },
      { label: "Integrasi MCP", href: "/platform/mcp", icon: PlugZap },
      { label: "Audit", href: "/platform/audit", icon: ScrollText },
      { label: "Kesehatan", href: "/platform/health", icon: HeartPulse },
    ];
  const base = `/workspace/${String(slug)}`;
  return [
    { label: "Beranda", href: base, icon: Home },
    { label: "Integrasi MCP", href: `${base}/mcp`, icon: PlugZap },
    { label: "Basis Pengetahuan", href: `${base}/knowledge`, icon: Database },
  ];
}

function secondaryNavigation(slug?: string): NavigationItem[] {
  return [{ label: "Audit", href: `/workspace/${String(slug)}/audit`, icon: ScrollText }];
}

function matchesRoute(pathname: string, item: NavigationItem, scope: AdminShellProps["scope"]) {
  if (pathname === item.href) return true;
  if (scope === "platform") return pathname.startsWith(`${item.href}/`);
  if (item.label === "Beranda") return false;
  // The legacy skill catalogue and detail routes belong to Integrasi MCP.
  if (item.label === "Integrasi MCP") {
    const base = item.href.slice(0, -"/mcp".length);
    return pathname.startsWith(`${item.href}/`) || pathname.startsWith(`${base}/skills`);
  }
  return pathname.startsWith(`${item.href}/`);
}

function ShellLink({ item, active }: { item: NavigationItem; active: boolean }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        render={
          <Link
            href={item.href}
            aria-current={active ? "page" : undefined}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          />
        }
      >
        <Icon aria-hidden="true" />
        <span>{item.label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function AdminShell({ scope, actor, institution, children }: AdminShellProps) {
  if (scope === "workspace" && !institution)
    throw new Error("Metadata instansi wajib untuk workspace.");
  const workspaceSlug = institution?.slug ?? "";
  const workspaceName = institution?.name ?? "Gov-Agent";
  const workspaceLogoUrl = institution?.logoUrl ?? null;
  const pathname = usePathname();
  const items = navigation(scope, institution?.slug);
  const secondaryItems = scope === "workspace" ? secondaryNavigation(institution?.slug) : [];
  const allItems = [...items, ...secondaryItems];
  const activeHref = allItems
    .filter((item) => matchesRoute(pathname, item, scope))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <div
      className={
        scope === "workspace" ? "management-theme management-theme--workspace" : "management-theme"
      }
    >
      <a className="management-skip-link" href="#management-content">
        Lewati ke konten utama
      </a>
      <SidebarProvider>
        <Sidebar collapsible="offcanvas">
          <SidebarHeader className="gap-4 border-b border-sidebar-border p-4">
            <Link
              href={scope === "platform" ? "/platform" : `/workspace/${workspaceSlug}`}
              className="flex min-w-0 items-center gap-3"
            >
              <span
                className={`management-institution-mark${scope === "platform" ? " management-institution-mark--platform" : ""}`}
              >
                {scope === "workspace" && workspaceLogoUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element -- institution logos are uploaded at runtime and cannot be declared as static Next image sources */
                  <img src={workspaceLogoUrl} alt={`Logo ${workspaceName}`} />
                ) : (
                  <Activity aria-hidden="true" />
                )}
              </span>
              <span className="min-w-0">
                <strong className="block truncate">
                  {scope === "platform" ? "Gov-Agent" : workspaceName}
                </strong>
                <span className="block truncate text-xs text-muted-foreground">
                  {scope === "platform" ? "Platform" : "Workspace instansi"}
                </span>
              </span>
            </Link>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Manajemen</SidebarGroupLabel>
              <SidebarGroupContent>
                <nav aria-label={scope === "platform" ? "Navigasi platform" : "Navigasi workspace"}>
                  <SidebarMenu>
                    {items.map((item) => (
                      <ShellLink key={item.href} item={item} active={item.href === activeHref} />
                    ))}
                  </SidebarMenu>
                </nav>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          {secondaryItems.length ? (
            <SidebarFooter>
              <SidebarGroup>
                <SidebarGroupLabel>Riwayat</SidebarGroupLabel>
                <SidebarGroupContent>
                  <nav aria-label="Navigasi sekunder workspace">
                    <SidebarMenu>
                      {secondaryItems.map((item) => (
                        <ShellLink key={item.href} item={item} active={item.href === activeHref} />
                      ))}
                    </SidebarMenu>
                  </nav>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarFooter>
          ) : null}
        </Sidebar>
        <SidebarInset id="management-content" tabIndex={-1}>
          <header className="management-topbar flex min-h-[72px] items-center gap-3 border-b border-border px-4 md:px-8">
            <SidebarTrigger aria-label="Buka navigasi" />
            {scope === "workspace" ? (
              <span className="management-mobile-identity min-w-0 flex-1 items-center gap-2 md:hidden">
                <span className="management-institution-mark management-institution-mark--small">
                  {workspaceLogoUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element -- institution logos are uploaded at runtime and cannot be declared as static Next image sources */
                    <img src={workspaceLogoUrl} alt={`Logo ${workspaceName}`} />
                  ) : (
                    <Activity aria-hidden="true" />
                  )}
                </span>
                <strong className="truncate">{workspaceName}</strong>
              </span>
            ) : null}
            <div
              className={
                scope === "workspace" ? "hidden min-w-0 flex-1 md:block" : "min-w-0 flex-1"
              }
            >
              <ManagementBreadcrumbs institution={institution} />
            </div>
            <Dialog>
              <DialogTrigger render={<Button variant="ghost" aria-label="Bantuan" />}>
                <CircleHelp aria-hidden="true" />
                <span className="hidden md:inline">Bantuan</span>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Bantuan manajemen</DialogTitle>
                  <DialogDescription>
                    Gunakan navigasi kontekstual untuk berpindah area. Status gagal dan tidak pasti
                    selalu menyertakan tindakan recovery; hubungi Platform Admin jika akses
                    workspace terblokir.
                  </DialogDescription>
                </DialogHeader>
              </DialogContent>
            </Dialog>
            <AccountMenu actor={actor} />
          </header>
          <div className="management-canvas">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}
