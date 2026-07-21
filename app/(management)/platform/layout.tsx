import type { ReactNode } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { requirePlatformAdmin } from "@/lib/auth/access";

export const dynamic = "force-dynamic";

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const actor = await requirePlatformAdmin();
  return (
    <AdminShell scope="platform" actorName={actor.displayName ?? actor.email}>
      {children}
    </AdminShell>
  );
}
