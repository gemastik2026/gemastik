import { PageHeader } from "@/components/admin/page-header";
import { AddSourceForm } from "@/components/knowledge/add-source-form";
import { SourceTable } from "@/components/knowledge/source-table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeSources } from "@/lib/knowledge/service";
import { addSourceAction } from "./actions";

export default async function KnowledgePage({ params }: { params: Promise<{ institutionSlug: string }> }) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const sources = await getKnowledgeSources(membership.institutionId);
  return <div className="flex flex-col gap-6"><PageHeader title="Sumber pengetahuan" description="Tambahkan dokumen privat, teks, atau URL resmi untuk pencarian agent." />
    <Card><CardHeader><CardTitle>Tambahkan sumber</CardTitle></CardHeader><CardContent><AddSourceForm onSubmit={addSourceAction.bind(null, institutionSlug)} /></CardContent></Card>
    {sources.length ? <SourceTable sources={sources} institutionSlug={institutionSlug} /> : <Empty><EmptyHeader><EmptyTitle>Belum ada sumber</EmptyTitle><EmptyDescription>Tambahkan sumber untuk mulai menyiapkan pengetahuan agent.</EmptyDescription></EmptyHeader></Empty>}
  </div>;
}
