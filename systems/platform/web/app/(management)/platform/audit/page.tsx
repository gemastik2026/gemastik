import { PageHeader } from "@/components/admin/page-header";
import { AuditWorkspace } from "@/components/audit/audit-workspace";
import { listPlatformAuditEvents, parseAuditFilters } from "@/lib/audit/service";
import { requirePlatformAdmin } from "@/lib/auth/access";

export default async function PlatformAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requirePlatformAdmin();
  const raw = await searchParams;
  const result = await listPlatformAuditEvents(actor, raw);
  const filters = parseAuditFilters(raw);
  const ownerValue =
    result.ownerFilter.kind === "all"
      ? undefined
      : result.ownerFilter.kind === "platform"
        ? "platform"
        : result.ownerFilter.institutionId;
  const current: Record<string, string | undefined> = {
    ...(filters.actor ? { actor: filters.actor } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.object ? { object: filters.object } : {}),
    ...(filters.result ? { result: filters.result } : {}),
    ...(filters.start ? { start: filters.start } : {}),
    ...(filters.end ? { end: filters.end } : {}),
    ...(ownerValue ? { owner: ownerValue } : {}),
    ...(result.page.page > 1 ? { page: String(result.page.page) } : {}),
  };
  const filterValues = Object.fromEntries(
    Object.entries(current).filter(([key]) => key !== "page"),
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit aktivitas"
        description="Riwayat baca-saja tindakan administratif di Platform dan seluruh instansi."
      />
      <AuditWorkspace
        scope="platform"
        filters={filterValues}
        ownerOptions={result.ownerOptions}
        events={result.page.items}
        previousCursor={result.page.previousCursor}
        nextCursor={result.page.nextCursor}
        pathname="/platform/audit"
        current={current}
        pageInfo={result.page}
      />
    </div>
  );
}
