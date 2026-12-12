export type SidebarLinkIcon = "home" | "clipboard" | "warning";

export interface SidebarLink {
  title: string;
  url: string;
  icon: SidebarLinkIcon;
  /** Prefix used to highlight the module while browsing its queue, history, or detail pages. */
  matchPath: string;
  /** Dashboard summary field used for the queue counter badge. */
  queueKey?: "pending" | "objections_pending";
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
    queueKey: "pending",
  },
  {
    title: "Keberatan",
    url: "/admin/keberatan/antrian",
    icon: "warning",
    matchPath: "/admin/keberatan",
    queueKey: "objections_pending",
  },
];

export function isSidebarLinkActive(link: SidebarLink, pathname: string): boolean {
  if (link.url === "/admin") return pathname === "/admin";
  return pathname === link.matchPath || pathname.startsWith(`${link.matchPath}/`);
}
