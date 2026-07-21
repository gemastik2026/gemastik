import type { ReactNode } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { requireInstitutionAdmin } from "@/lib/auth/access";

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { actor } = await requireInstitutionAdmin(institutionSlug);
  return (
    <AdminShell
      actorName={actor.displayName ?? actor.email}
      institutionSlug={institutionSlug}
      scope="workspace"
    >
      {children}
    </AdminShell>
  );
}
