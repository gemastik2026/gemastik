export type SidebarLinkIcon = "home" | "clipboard" | "warning";

export interface SidebarLink {
  title: string;
  url: string;
  icon: SidebarLinkIcon;
  /** Prefix used to highlight the module while browsing its queue, history, or detail pages. */
  matchPath: string;
  /** Dashboard summary fields summed into the open-ticket counter badge. */
  queueKeys?: Array<"pending" | "in_progress" | "objections_pending" | "objections_in_progress">;
}

export const sidebarLinks: SidebarLink[] = [
  {
    title: "Beranda",
    url: "/admin",
    icon: "home",
    matchPath: "/admin",
  },
  {
    title: "Permohonan",
    url: "/admin/permohonan/antrian",
    icon: "clipboard",
    matchPath: "/admin/permohonan",
    queueKeys: ["pending", "in_progress"],
  },
  {
    title: "Keberatan",
    url: "/admin/keberatan/antrian",
    icon: "warning",
    matchPath: "/admin/keberatan",
    queueKeys: ["objections_pending", "objections_in_progress"],
  },
];

export function isSidebarLinkActive(link: SidebarLink, pathname: string): boolean {
  if (link.url === "/admin") return pathname === "/admin";
  return pathname === link.matchPath || pathname.startsWith(`${link.matchPath}/`);
}
