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
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  return (
    <AdminShell
      scope="workspace"
      actor={{ name: actor.displayName ?? actor.email, email: actor.email }}
      institution={{ slug: membership.institutionSlug, name: membership.institutionName, logoUrl: membership.institutionLogoUrl }}
      workspaces={actor.memberships
        .filter((item: { institutionStatus: string; membershipStatus: string }) => item.institutionStatus === "active" && item.membershipStatus === "active")
        .map((item: { institutionSlug: string; institutionName: string }) => ({ slug: item.institutionSlug, name: item.institutionName }))}
    >
      {children}
    </AdminShell>
  );
}
