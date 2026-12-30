"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ComponentType, type ReactNode } from "react";
import AtlasButton from "@atlaskit/button/default/button";
import ModalDialog, { ModalBody, ModalHeader, ModalTitle } from "@atlaskit/modal-dialog";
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
import { t } from "@/lib/i18n";

type WorkspaceOption = { slug: string; name: string; logoUrl?: string | undefined };
type NavigationItem = {
  label: string;
  href: string;
  icon: ComponentType<
    { className?: string | undefined } & { "aria-hidden"?: boolean | "true" | undefined }
  >;
};
type AdminShellProps = {
  scope: "platform" | "workspace";
  actor: { name: string; email: string };
  institution?: WorkspaceOption | undefined;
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
  const [helpOpen, setHelpOpen] = useState(false);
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
        {t("ui.lewati-ke-konten-utama.71ec44cb")}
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
                  <Image
                    src={workspaceLogoUrl}
                    alt={`Logo ${workspaceName}`}
                    width={40}
                    height={40}
                    unoptimized
                  />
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
              <SidebarGroupLabel>{t("ui.manajemen.1edebd1f")}</SidebarGroupLabel>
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
                <SidebarGroupLabel>{t("ui.riwayat.bdeacd17")}</SidebarGroupLabel>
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
                    <Image
                      src={workspaceLogoUrl}
                      alt={`Logo ${workspaceName}`}
                      width={28}
                      height={28}
                      unoptimized
                    />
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
            <AtlasButton
              appearance="subtle"
              aria-label="Bantuan"
              onClick={() => {
                setHelpOpen(true);
              }}
            >
              <span className="management-help-label">
                <CircleHelp aria-hidden="true" />
                <span className="hidden md:inline">{t("ui.bantuan.a19b1c96")}</span>
              </span>
            </AtlasButton>
            {helpOpen ? (
              <ModalDialog
                label={t("ui.bantuan-manajemen.21b8ca9f")}
                onClose={() => {
                  setHelpOpen(false);
                }}
                shouldReturnFocus
              >
                <ModalHeader hasCloseButton closeButtonLabel="Close">
                  <ModalTitle>{t("ui.bantuan-manajemen.21b8ca9f")}</ModalTitle>
                </ModalHeader>
                <ModalBody>
                  <p>{t("ui.gunakan-navigasi-kontekstual-unt.cc6eb97a")}</p>
                </ModalBody>
              </ModalDialog>
            ) : null}
            <AccountMenu actor={actor} />
          </header>
          <div className="management-canvas">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}
