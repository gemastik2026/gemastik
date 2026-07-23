import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { getAgentEditorData } from "@/lib/agents/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getPublicationState } from "@/lib/publication/service";
import { VersionWorkspace } from "@/components/publication/version-workspace";
import { publishAgentAction, rollbackAgentAction } from "./actions";

export default async function VersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<{ agentId?: string; from?: string; to?: string }>;
}) {
  const [{ institutionSlug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const editor = await getAgentEditorData(membership.institutionId);
  if (editor.agents.length === 0) return <div className="flex flex-col gap-6">
    <PageHeader title="Versi agent" description="Publikasikan snapshot yang telah lulus seluruh pemeriksaan." />
    <Empty><EmptyHeader><EmptyTitle>Belum ada agent</EmptyTitle><EmptyDescription>Buat dan simpan agent sebelum membuka riwayat versi.</EmptyDescription></EmptyHeader></Empty>
  </div>;
  const selectedId = query.agentId ?? editor.agents[0].id;
  const selected = editor.agents.find((agent) => agent.id === selectedId) ?? editor.agents[0];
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
    <VersionWorkspace
      institutionSlug={institutionSlug}
      state={state}
      agents={editor.agents}
      selectedAgentId={selected.id}
      fromId={query.from}
      toId={query.to}
      onPublish={publish}
      onRollback={rollback}
    />
  </div>;
}
