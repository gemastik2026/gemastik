import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { AuditFilters } from "@/components/audit/audit-filters";
import { AuditTable } from "@/components/audit/audit-table";
import { Button } from "@/components/ui/button";
import { listTenantAuditEvents, parseAuditFilters } from "@/lib/audit/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";

export default async function AuditPage({ params, searchParams }: { params: Promise<{ institutionSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { institutionSlug } = await params;
  const raw = await searchParams;
  const { actor } = await requireInstitutionAdmin(institutionSlug);
  const filters = parseAuditFilters(raw);
  const result = await listTenantAuditEvents(actor, institutionSlug, raw);
  const query = new URLSearchParams(Object.entries(raw).flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : []));
  if (result.nextCursor) query.set("cursor", result.nextCursor);
  return <div className="flex flex-col gap-6"><PageHeader title="Audit aktivitas" description="Riwayat baca-saja tindakan administratif di workspace ini." /><AuditFilters values={filters} /><AuditTable events={result.rows} />{result.nextCursor ? <Button variant="outline" render={<Link href={`?${query}`} />}>Halaman berikutnya</Button> : null}</div>;
}
