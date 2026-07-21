import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { PublishChecklist } from "@/components/publication/publish-checklist";
import { VersionTable } from "@/components/publication/version-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { getAgentEditorData } from "@/lib/agents/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getPublicationState } from "@/lib/publication/service";
import { publishAgentAction, rollbackAgentAction } from "./actions";

export default async function VersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<{ agentId?: string }>;
}) {
  const [{ institutionSlug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const editor = await getAgentEditorData(membership.institutionId);
  if (editor.agents.length === 0) return <div className="flex flex-col gap-6">
    <PageHeader title="Versi agent" description="Publikasikan snapshot yang telah lulus seluruh pemeriksaan." />
    <Empty><EmptyHeader><EmptyTitle>Belum ada agent</EmptyTitle><EmptyDescription>Buat dan simpan agent sebelum membuka riwayat versi.</EmptyDescription></EmptyHeader></Empty>
  </div>;
  const selected = editor.agents.find((agent) => agent.id === query.agentId) ?? editor.agents[0];
  const state = await getPublicationState(membership.institutionId, selected.id);
  const publish = publishAgentAction.bind(null, institutionSlug, selected.id);
  const rollback = rollbackAgentAction.bind(null, institutionSlug, selected.id);

  return <div className="flex flex-col gap-6">
    <PageHeader title="Versi agent" description="Pemeriksaan memakai status database terbaru; publikasi dan rollback langsung dilakukan admin instansi." />
    {editor.agents.length > 1 ? <nav aria-label="Pilih agent" className="flex flex-wrap gap-2">
      {editor.agents.map((agent) => <Button key={agent.id} variant={agent.id === selected.id ? "secondary" : "outline"} render={<Link href={`/workspace/${institutionSlug}/versions?agentId=${agent.id}`} />}>
        {agent.name}
      </Button>)}
    </nav> : null}
    <Card>
      <CardHeader><CardTitle>{state.agent.name}</CardTitle><CardDescription>Draft lock version {state.agent.lockVersion}. Pemeriksaan selalu memakai status terbaru.</CardDescription></CardHeader>
      <CardContent><PublishChecklist agentName={state.agent.name} checks={state.checks} onPublish={publish} /></CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Riwayat versi</CardTitle><CardDescription>Snapshot bersifat immutable. Rollback hanya memindahkan versi aktif dan tidak menghapus versi yang lebih baru.</CardDescription></CardHeader>
      <CardContent>{state.versions.length
        ? <VersionTable versions={state.versions} onRollback={rollback} />
        : <Empty><EmptyHeader><EmptyTitle>Belum ada versi</EmptyTitle><EmptyDescription>Publikasikan draft setelah seluruh pemeriksaan lulus.</EmptyDescription></EmptyHeader></Empty>}
      </CardContent>
    </Card>
  </div>;
}
