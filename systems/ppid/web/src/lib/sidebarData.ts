export interface SidebarGroupData {
  title: string;
  icon: "Clipboard" | "MessageSquareWarning";
  items: Array<{ title: string; url: string; isActive: boolean }>;
}

export function getSidebarData(pathname: string): { navMain: SidebarGroupData[] } {
  return {
    navMain: [
      {
        title: "Kelola Permohonan",
        icon: "Clipboard",
        items: [
          {
            title: "Antrian Permohonan",
            url: "/admin/permohonan/antrian",
            isActive: pathname === "/admin/permohonan/antrian",
          },
          {
            title: "Riwayat Permohonan",
            url: "/admin/permohonan/riwayat",
            isActive: pathname === "/admin/permohonan/riwayat",
          },
        ],
      },
      {
        title: "Kelola Keberatan",
        icon: "MessageSquareWarning",
        items: [
          {
            title: "Antrian Keberatan",
            url: "/admin/keberatan/antrian",
            isActive: pathname === "/admin/keberatan/antrian",
          },
          {
            title: "Riwayat Keberatan",
            url: "/admin/keberatan/riwayat",
            isActive: pathname === "/admin/keberatan/riwayat",
          },
        ],
      },
    ],
  };
}
