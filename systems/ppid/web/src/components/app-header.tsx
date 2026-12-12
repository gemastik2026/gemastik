import { Link, useNavigate } from "react-router-dom";
import { ChevronDown, LogOut } from "lucide-react";
import { PpIdIdentity } from "@/components/brand";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useAuth } from "@/contexts/AuthContext";
import { useQueueSummaryOptional } from "@/contexts/QueueSummaryContext";

type AppHeaderProps = {
  /** The login page reuses the header identity without a sidebar trigger or account menu. */
  variant?: "admin" | "login";
};

function AccountMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const queueSummary = useQueueSummaryOptional();

  const handleLogout = () => {
    queueSummary?.clear();
    void logout().then(() => {
      void navigate("/admin/login", { replace: true });
    });
  };

  const initial = user?.username.slice(0, 1).toUpperCase() ?? "A";

  return (
    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="hidden md:inline-flex"
        onClick={handleLogout}
      >
        <LogOut data-icon="inline-start" />
        Keluar Sesi
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="h-10 gap-2 rounded-md px-1.5 sm:px-2"
            aria-label="Menu akun"
          >
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground"
            >
              {initial}
            </span>
            <span className="hidden max-w-40 truncate text-sm font-semibold md:block">
              {user?.username}
            </span>
            <ChevronDown className="hidden text-muted-foreground md:block" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" className="w-56 rounded-md p-1">
          <DropdownMenuLabel className="px-2 py-1.5">
            <span className="block truncate text-sm font-semibold">{user?.username ?? "Admin"}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              Administrator PPID
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={handleLogout}
            className="cursor-pointer rounded-md p-2 text-sm font-semibold text-destructive focus:bg-destructive/10 focus:text-destructive"
          >
            <LogOut className="mr-2" aria-hidden="true" />
            Keluar Sesi
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function AppHeader({ variant = "admin" }: AppHeaderProps) {
  return (
    <header
      data-slot="app-header"
      className="sticky top-0 z-30 w-full shrink-0 border-b border-border bg-card"
    >
      <div className="flex h-16 w-full items-center gap-2 px-4 md:px-6">
        {variant === "admin" ? <SidebarTrigger className="size-9 shrink-0" /> : null}

        <Link
          to={variant === "login" ? "/admin/login" : "/admin"}
          className="flex min-w-0 items-center rounded-md px-1 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="PPID Kabupaten Bojonegoro"
        >
          <PpIdIdentity />
        </Link>

        {variant === "admin" ? (
          <div className="ml-auto flex items-center">
            <AccountMenu />
          </div>
        ) : null}
      </div>
    </header>
  );
}
