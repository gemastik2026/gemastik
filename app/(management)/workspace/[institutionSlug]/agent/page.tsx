import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getAgentEditorData } from "@/lib/agents/service";
import { createAgentAction } from "./actions";

export default async function AgentListPage({ params }: { params: Promise<{ institutionSlug: string }> }) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const data = await getAgentEditorData(membership.institutionId);
  return <div className="flex flex-col gap-6">
    <PageHeader title="Agent & Skill" description="Kelola agent, keahlian, sumber, dan skenario uji." action={<form action={createAgentAction.bind(null, institutionSlug)}><Button type="submit">Buat agent</Button></form>} />
    {data.agents.length ? <div className="flex flex-col gap-3">{data.agents.map((agent) => <Card key={agent.id}><CardHeader><CardTitle>{agent.name}</CardTitle><CardDescription>Status: {agent.status === "draft" ? "Draf" : "Dipublikasikan"}</CardDescription></CardHeader><CardContent><Button variant="outline" render={<Link href={`/workspace/${institutionSlug}/agent/${agent.id}`} />}>Buka editor</Button></CardContent></Card>)}</div> : <Empty><EmptyHeader><EmptyTitle>Belum ada agent</EmptyTitle><EmptyDescription>Buat agent untuk mulai menyusun keahlian dan konfigurasi layanan.</EmptyDescription></EmptyHeader></Empty>}
  </div>;
}
