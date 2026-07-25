import { Suspense } from "react";
import { PageHeader } from "@/components/admin/page-header";
import { SandboxConsole } from "@/components/sandbox/sandbox-console";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { resolveSandboxSelection } from "@/lib/sandbox/view-model";
import { confirmSandboxMutationAction, runSandboxAction } from "./actions";

export default async function SandboxPage({ params, searchParams }: { params: Promise<{ institutionSlug: string }>; searchParams: Promise<{ agentId?: string; scenarioId?: string }> }) {
  const { institutionSlug } = await params;
  const raw = await searchParams;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();
  const agentsResult = await supabase.from("agents").select("id,name").eq("institution_id", membership.institutionId).order("name");
  if (agentsResult.error) throw new Error("Data sandbox tidak dapat dimuat.");
  const scenariosResult = await supabase.from("agent_test_scenarios").select("id,agent_id,name,input").eq("institution_id", membership.institutionId).order("name");
  if (scenariosResult.error) throw new Error("Data sandbox tidak dapat dimuat.");
  const agents = agentsResult.data.map((agent) => ({
    id: agent.id,
    name: agent.name,
    scenarios: scenariosResult.data.filter((scenario) => scenario.agent_id === agent.id).map((scenario) => ({ id: scenario.id, name: scenario.name, input: scenario.input })),
  }));
  const initialSelection = resolveSandboxSelection(agents, raw);
  return <div className="flex flex-col gap-6">
    <PageHeader title="Sandbox agent" description="Jalankan agent live dengan grounding, policy tool, dan trace terstruktur." />
    {agents.length ? <Suspense><SandboxConsole agents={agents} initialSelection={initialSelection} onRun={runSandboxAction.bind(null, institutionSlug)} onConfirm={confirmSandboxMutationAction.bind(null, institutionSlug)} /></Suspense> : <Empty><EmptyHeader><EmptyTitle>Belum ada agent</EmptyTitle><EmptyDescription>Buat agent terlebih dahulu sebelum menjalankan sandbox.</EmptyDescription></EmptyHeader></Empty>}
  </div>;
}
