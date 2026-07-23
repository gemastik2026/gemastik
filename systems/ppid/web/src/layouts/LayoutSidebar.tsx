import { Link, Outlet, useLocation } from "react-router-dom"
import { AppSidebar } from "@/components/app-sidebar"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"

function getBreadcrumb(pathname: string): { parent?: { label: string; to: string }; current: string } {
  if (pathname === "/admin") return { current: "Beranda" }
  if (pathname === "/admin/permohonan/antrian") return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Antrian" }
  if (pathname === "/admin/permohonan/riwayat") return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Riwayat" }
  if (/^\/admin\/permohonan\/\d+$/.test(pathname)) return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Detail" }
  if (pathname === "/admin/keberatan/antrian") return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Antrian" }
  if (pathname === "/admin/keberatan/riwayat") return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Riwayat" }
  if (/^\/admin\/keberatan\/\d+$/.test(pathname)) return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Detail" }
  return { current: "Admin PPID" }
}

export default function LayoutSidebar() {
  const { pathname } = useLocation()
  const breadcrumb = getBreadcrumb(pathname)

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0 bg-slate-50">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-white px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 h-4" />
          <Breadcrumb>
            <BreadcrumbList>
              {breadcrumb.parent && <><BreadcrumbItem className="hidden sm:block"><BreadcrumbLink asChild><Link to={breadcrumb.parent.to}>{breadcrumb.parent.label}</Link></BreadcrumbLink></BreadcrumbItem><BreadcrumbSeparator className="hidden sm:block" /></>}
              <BreadcrumbItem><BreadcrumbPage>{breadcrumb.current}</BreadcrumbPage></BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        </header>
        <div className="min-w-0 flex-1"><Outlet /></div>
      </SidebarInset>
    </SidebarProvider>
  )
}
