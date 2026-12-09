import { PageHeader } from "@/components/admin/page-header";
import { AuditWorkspace } from "@/components/audit/audit-workspace";
import { listTenantAuditEvents, parseAuditFilters } from "@/lib/audit/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";

export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { institutionSlug } = await params;
  const raw = await searchParams;
  const { actor } = await requireInstitutionAdmin(institutionSlug);
  const filters = parseAuditFilters(raw);
  const page = await listTenantAuditEvents(actor, institutionSlug, raw);
  const pathname = `/workspace/${institutionSlug}/audit`;
  const current: Record<string, string | undefined> = {
    ...(filters.actor ? { actor: filters.actor } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.object ? { object: filters.object } : {}),
    ...(filters.result ? { result: filters.result } : {}),
    ...(filters.start ? { start: filters.start } : {}),
    ...(filters.end ? { end: filters.end } : {}),
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit aktivitas"
        description="Riwayat baca-saja tindakan administratif di workspace ini."
      />
      <AuditWorkspace
        institutionSlug={institutionSlug}
        filters={current}
        events={page.items}
        previousCursor={page.previousCursor}
        nextCursor={page.nextCursor}
        pathname={pathname}
        current={current}
      />
    </div>
  );
}
