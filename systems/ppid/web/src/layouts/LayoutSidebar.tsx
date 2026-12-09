import { Link, Outlet, useLocation } from "react-router-dom";
import { AppSidebar } from "@/components/app-sidebar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";

function getBreadcrumb(pathname: string): {
  parent?: { label: string; to: string };
  current: string;
} {
  if (pathname === "/admin") return { current: "Beranda" };
  if (pathname === "/admin/permohonan/antrian")
    return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Antrian" };
  if (pathname === "/admin/permohonan/riwayat")
    return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Riwayat" };
  if (/^\/admin\/permohonan\/\d+$/.test(pathname))
    return { parent: { label: "Permohonan", to: "/admin/permohonan/antrian" }, current: "Detail" };
  if (pathname === "/admin/keberatan/antrian")
    return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Antrian" };
  if (pathname === "/admin/keberatan/riwayat")
    return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Riwayat" };
  if (/^\/admin\/keberatan\/\d+$/.test(pathname))
    return { parent: { label: "Keberatan", to: "/admin/keberatan/antrian" }, current: "Detail" };
  return { current: "Admin PPID" };
}

export default function LayoutSidebar() {
  const { pathname } = useLocation();
  const breadcrumb = getBreadcrumb(pathname);

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0 bg-background">
        <header className="sticky top-0 z-20 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/90">
          <div className="flex h-14 w-full items-center gap-2 px-4 md:px-6">
            <SidebarTrigger className="-ml-1" />
            <Breadcrumb>
              <BreadcrumbList>
                {breadcrumb.parent && (
                  <>
                    <BreadcrumbItem className="hidden sm:block">
                      <BreadcrumbLink asChild>
                        <Link to={breadcrumb.parent.to}>{breadcrumb.parent.label}</Link>
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="hidden sm:block" />
                  </>
                )}
                <BreadcrumbItem>
                  <BreadcrumbPage>{breadcrumb.current}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>
        </header>
        <div className="flex min-w-0 flex-1 justify-center">
          <div className="min-w-0 flex-1 px-4 md:px-6">
            <Outlet />
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
