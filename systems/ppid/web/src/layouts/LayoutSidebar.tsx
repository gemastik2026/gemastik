import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { AppHeader } from "@/components/app-header";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { QueueSummaryProvider } from "@/contexts/QueueSummaryContext";

function focusPageHeading() {
  const heading = document.querySelector<HTMLElement>('[data-slot="page-heading"]');
  if (!heading) return false;
  heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
  return true;
}

function AdminShell() {
  const { pathname } = useLocation();
  const { setOpenMobile } = useSidebar();
  const firstRender = useRef(true);

  useEffect(() => {
    // A route change always dismisses the mobile drawer, even when triggered by history or keys.
    setOpenMobile(false);

    if (firstRender.current) {
      firstRender.current = false;
      return;
    }

    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (focusPageHeading() || attempts >= 20) {
        window.clearInterval(timer);
      }
    }, 100);

    return () => {
      window.clearInterval(timer);
    };
  }, [pathname, setOpenMobile]);

  return (
    <>
      <AppHeader />
      <div className="flex min-h-0 min-w-0 flex-1">
        <AppSidebar />
        <SidebarInset className="min-w-0 bg-background">
          <div className="flex min-h-0 min-w-0 flex-1 justify-center">
            <div className="@container min-w-0 flex-1 px-4 py-4 md:px-6 md:py-6">
              <Outlet />
            </div>
          </div>
        </SidebarInset>
      </div>
    </>
  );
}

export default function LayoutSidebar() {
  const layoutStyle = {
    "--ppid-header-height": "4rem",
    "--sidebar-width": "14rem",
    "--sidebar-width-icon": "4rem",
  } as CSSProperties;

  return (
    <QueueSummaryProvider>
      <SidebarProvider className="flex min-h-svh w-full flex-col" style={layoutStyle}>
        <AdminShell />
      </SidebarProvider>
    </QueueSummaryProvider>
  );
}
