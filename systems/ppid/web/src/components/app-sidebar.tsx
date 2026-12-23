import { Link, useLocation } from "react-router-dom";
import { ClipboardList, Home, MessageSquareWarning, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useSidebar } from "@/components/ui/sidebar-context";
import { SheetClose } from "@/components/ui/sheet";
import { useQueueSummaryOptional } from "@/contexts/queue-summary-context";
import { isSidebarLinkActive, sidebarLinks, type SidebarLinkIcon } from "@/lib/sidebarData";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const icons: Record<SidebarLinkIcon, React.ComponentType<React.ComponentProps<"svg">>> = {
  home: Home,
  clipboard: ClipboardList,
  warning: MessageSquareWarning,
};

export function AppSidebar() {
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const summary = useQueueSummaryOptional()?.summary ?? null;

  return (
    <Sidebar collapsible="icon" className="border-r border-sidebar-border">
      {isMobile ? (
        <SidebarHeader className="flex-row items-center justify-between gap-2 p-3">
          <span className="text-sm font-semibold text-sidebar-foreground">
            {t("ui.menu-utama.b0ea4622")}
          </span>
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9"
              aria-label="Tutup menu"
            >
              <X aria-hidden="true" />
            </Button>
          </SheetClose>
        </SidebarHeader>
      ) : null}

      <SidebarContent className="gap-1 p-2">
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="px-3 text-[11px] font-bold tracking-wider text-sidebar-foreground/60 uppercase">
            {t("ui.navigasi-utama.869d117f")}
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">
              {sidebarLinks.map((link) => {
                const Icon = icons[link.icon];
                const active = isSidebarLinkActive(link, pathname);
                const count =
                  summary && link.queueKeys
                    ? link.queueKeys.reduce((total, key) => total + summary[key], 0)
                    : null;
                const countLabel = count === null ? "" : `, ${String(count)} terbuka`;
                const tooltip =
                  count === null ? link.title : `${link.title} · ${String(count)} terbuka`;

                return (
                  <SidebarMenuItem key={link.url}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      tooltip={tooltip}
                      className={cn(
                        "h-10 rounded-md px-3 text-sm font-medium text-sidebar-foreground",
                        "data-[active=true]:bg-accent data-[active=true]:font-semibold data-[active=true]:text-primary",
                      )}
                    >
                      <Link
                        to={link.url}
                        aria-label={`${link.title}${countLabel}`}
                        aria-current={active ? "page" : undefined}
                        onClick={() => {
                          if (isMobile) setOpenMobile(false);
                        }}
                      >
                        <Icon
                          aria-hidden="true"
                          className={cn(
                            "shrink-0",
                            active ? "text-primary" : "text-muted-foreground",
                          )}
                        />
                        <span className="truncate">{link.title}</span>
                      </Link>
                    </SidebarMenuButton>

                    {count === null ? null : (
                      <SidebarMenuBadge
                        aria-hidden="true"
                        className="rounded-full bg-accent text-xs font-semibold text-primary"
                      >
                        {count}
                      </SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
