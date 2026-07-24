import { useState } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { ChevronRight, Clipboard, Home, LogOut, MessageSquareWarning, MoreVertical } from "lucide-react"
import LogoBojonegoro from "@/assets/Logo-Bojonegoro.png"
import { useAuth } from "@/contexts/AuthContext"
import { getSidebarData } from "@/lib/sidebarData"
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
} from "@/components/ui/sidebar"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

const icons = { Clipboard, MessageSquareWarning }

export function AppSidebar() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const data = getSidebarData(location.pathname)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    "Kelola Permohonan": location.pathname.startsWith("/admin/permohonan"),
    "Kelola Keberatan": location.pathname.startsWith("/admin/keberatan"),
  }))

  const handleLogout = async () => {
    await logout()
    navigate("/admin/login", { replace: true })
  }

  return (
    <Sidebar className="border-r border-slate-200 bg-white">
      <SidebarHeader className="border-b border-slate-100 p-4">
        <Link to="/admin" className="flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-slate-100/80">
          <img src={LogoBojonegoro} className="h-9 w-9 object-contain" alt="" />
          <div className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-bold text-slate-900">Admin PPID</span>
            <span className="block truncate text-xs text-slate-500">Kabupaten Bojonegoro</span>
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent className="px-3 py-4 space-y-6">
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Navigasi Utama
          </SidebarGroupLabel>
          <SidebarGroupContent className="mt-2">
            <SidebarMenu className="space-y-1">
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === "/admin"}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all ${
                    location.pathname === "/admin"
                      ? "bg-blue-700 text-white shadow-xs hover:bg-blue-800"
                      : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <Link to="/admin">
                    <Home className="h-4 w-4 shrink-0" />
                    <span>Beranda</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>

              {data.navMain.map((group) => {
                const Icon = icons[group.icon]
                const active = group.items.some((item) => item.isActive)
                  || (group.icon === "Clipboard" && /^\/admin\/permohonan\/\d+$/.test(location.pathname))
                  || (group.icon === "MessageSquareWarning" && /^\/admin\/keberatan\/\d+$/.test(location.pathname))
                return (
                  <Collapsible key={group.title} open={openGroups[group.title] || active} onOpenChange={(open) => setOpenGroups((current) => ({ ...current, [group.title]: open }))}>
                    <SidebarMenuItem>
                      <CollapsibleTrigger asChild>
                        <SidebarMenuButton
                          className={`flex w-full items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all ${
                            active
                              ? "bg-blue-50 text-blue-900 font-bold"
                              : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                          }`}
                        >
                          <Icon className={`h-4 w-4 shrink-0 ${active ? "text-blue-700" : "text-slate-500"}`} />
                          <span>{group.title}</span>
                          <ChevronRight className="ml-auto h-4 w-4 text-slate-400 transition-transform data-[state=open]:rotate-90" />
                        </SidebarMenuButton>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenu className="ml-3 mt-1 space-y-1 border-l-2 border-slate-200 pl-3 w-auto">
                          {group.items.map((item) => (
                            <SidebarMenuItem key={item.url}>
                              <SidebarMenuButton
                                asChild
                                isActive={item.isActive}
                                className={`block w-full rounded-md px-3 py-1.5 text-xs font-semibold transition-all ${
                                  item.isActive
                                    ? "bg-blue-700 text-white font-bold shadow-2xs"
                                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                                }`}
                              >
                                <Link to={item.url} className="truncate block">{item.title}</Link>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          ))}
                        </SidebarMenu>
                      </CollapsibleContent>
                    </SidebarMenuItem>
                  </Collapsible>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-slate-100 p-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" className="w-full rounded-xl hover:bg-slate-100 p-2">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-700 text-sm font-bold text-white shadow-xs shrink-0">
                    {user?.username.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1 text-left leading-tight">
                    <span className="block truncate text-sm font-bold text-slate-900">{user?.username}</span>
                    <span className="block truncate text-xs text-slate-500">Administrator PPID</span>
                  </div>
                  <MoreVertical className="h-4 w-4 text-slate-400 shrink-0" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="w-52 rounded-xl shadow-lg border border-slate-200 p-1">
                <DropdownMenuItem onClick={handleLogout} className="cursor-pointer rounded-lg text-sm text-red-600 focus:bg-red-50 focus:text-red-700 font-semibold p-2">
                  <LogOut className="mr-2 h-4 w-4" /> Keluar Sesi
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}
