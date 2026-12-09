import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronRight,
  Clipboard,
  Home,
  LogOut,
  MessageSquareWarning,
  MoreVertical,
} from "lucide-react";
import LogoBojonegoro from "@/assets/Logo-Bojonegoro.png";
import { useAuth } from "@/contexts/AuthContext";
import { getSidebarData } from "@/lib/sidebarData";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const icons = { Clipboard, MessageSquareWarning };

export function AppSidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const data = getSidebarData(location.pathname);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    "Kelola Permohonan": location.pathname.startsWith("/admin/permohonan"),
    "Kelola Keberatan": location.pathname.startsWith("/admin/keberatan"),
  }));

  const handleLogout = () => {
    void logout().then(() => {
      void navigate("/admin/login", { replace: true });
    });
  };

  return (
    <Sidebar className="border-r border-sidebar-border bg-sidebar">
      <SidebarHeader className="p-4">
        <Link
          to="/admin"
          className="flex items-center gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-sidebar-accent"
        >
          <img src={LogoBojonegoro} className="h-9 w-9 object-contain" alt="" />
          <div className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-bold text-sidebar-foreground">
              Admin PPID
            </span>
            <span className="block truncate text-xs text-sidebar-foreground/70">
              Kabupaten Bojonegoro
            </span>
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent className="gap-6 px-3 py-4">
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="px-3 text-[11px] font-bold uppercase tracking-wider text-sidebar-foreground/60">
            Navigasi Utama
          </SidebarGroupLabel>
          <SidebarGroupContent className="mt-2">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === "/admin"}
                  className={cn(
                    "h-10 rounded-md px-3 font-semibold",
                    "data-[active=true]:bg-sidebar-primary data-[active=true]:text-sidebar-primary-foreground",
                  )}
                >
                  <Link to="/admin">
                    <Home className="shrink-0" />
                    <span>Beranda</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>

              {data.navMain.map((group) => {
                const Icon = icons[group.icon];
                const active =
                  group.items.some((item) => item.isActive) ||
                  (group.icon === "Clipboard" &&
                    /^\/admin\/permohonan\/\d+$/.test(location.pathname)) ||
                  (group.icon === "MessageSquareWarning" &&
                    /^\/admin\/keberatan\/\d+$/.test(location.pathname));
                return (
                  <Collapsible
                    key={group.title}
                    open={openGroups[group.title] || active}
                    onOpenChange={(open) => {
                      setOpenGroups((current) => ({ ...current, [group.title]: open }));
                    }}
                  >
                    <SidebarMenuItem>
                      <CollapsibleTrigger asChild>
                        <SidebarMenuButton
                          isActive={active}
                          className={cn(
                            "h-10 rounded-md px-3 font-semibold",
                            "data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-foreground",
                          )}
                        >
                          <Icon
                            className={cn(
                              "shrink-0",
                              active ? "text-sidebar-primary" : "text-sidebar-foreground/70",
                            )}
                          />
                          <span>{group.title}</span>
                          <ChevronRight className="ml-auto text-sidebar-foreground/60 transition-transform data-[state=open]:rotate-90" />
                        </SidebarMenuButton>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenu className="mt-1 ml-3 w-auto border-l border-sidebar-border pl-3">
                          {group.items.map((item) => (
                            <SidebarMenuItem key={item.url}>
                              <SidebarMenuButton
                                asChild
                                isActive={item.isActive}
                                size="sm"
                                className={cn(
                                  "rounded-md px-3 font-medium",
                                  "data-[active=true]:bg-sidebar-primary data-[active=true]:text-sidebar-primary-foreground",
                                )}
                              >
                                <Link to={item.url} className="block truncate">
                                  {item.title}
                                </Link>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          ))}
                        </SidebarMenu>
                      </CollapsibleContent>
                    </SidebarMenuItem>
                  </Collapsible>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border p-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" className="w-full rounded-md p-2">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-sidebar-primary text-sm font-bold text-sidebar-primary-foreground">
                    {user?.username.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1 text-left leading-tight">
                    <span className="block truncate text-sm font-bold text-sidebar-foreground">
                      {user?.username}
                    </span>
                    <span className="block truncate text-xs text-sidebar-foreground/70">
                      Administrator PPID
                    </span>
                  </div>
                  <MoreVertical className="shrink-0 text-sidebar-foreground/60" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="w-52 rounded-md p-1">
                <DropdownMenuItem
                  onClick={handleLogout}
                  className="cursor-pointer rounded-md p-2 text-sm font-semibold text-destructive focus:bg-destructive/10 focus:text-destructive"
                >
                  <LogOut className="mr-2" /> Keluar Sesi
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
