import { Suspense } from "react";
import { PageHeader } from "@/components/admin/page-header";
import { SandboxConsole } from "@/components/sandbox/sandbox-console";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { agentDraftSchema } from "@/lib/agents/schema";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { resolveSandboxSelection } from "@/lib/sandbox/view-model";
import { confirmSandboxMutationAction, runSandboxAction } from "./actions";

function snapshotRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export default async function SandboxPage({ params, searchParams }: { params: Promise<{ institutionSlug: string }>; searchParams: Promise<{ agentId?: string; target?: string; scenarioId?: string }> }) {
  const { institutionSlug } = await params;
  const raw = await searchParams;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();
  const agentsResult = await supabase.from("agents").select("id,name,active_version_id").eq("institution_id", membership.institutionId).order("name");
  if (agentsResult.error) throw new Error("Data sandbox tidak dapat dimuat.");
  const activeVersionIds = agentsResult.data.flatMap((agent) => agent.active_version_id ? [agent.active_version_id] : []);
  const [scenariosResult, versionsResult] = await Promise.all([
    supabase.from("agent_test_scenarios").select("id,agent_id,name,input").eq("institution_id", membership.institutionId).order("name"),
    activeVersionIds.length
      ? supabase.from("agent_versions").select("id,agent_id,snapshot").eq("institution_id", membership.institutionId).in("id", activeVersionIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (scenariosResult.error || versionsResult.error) throw new Error("Data sandbox tidak dapat dimuat.");
  const agents = agentsResult.data.map((agent) => ({
    id: agent.id,
    name: agent.name,
    activeVersionId: agent.active_version_id,
    scenarios: scenariosResult.data.filter((scenario) => scenario.agent_id === agent.id).map((scenario) => ({ id: scenario.id, name: scenario.name, input: scenario.input })),
    activeVersionScenarios: versionsResult.data
      .filter((version) => version.id === agent.active_version_id && version.agent_id === agent.id)
      .flatMap((version) => agentDraftSchema.parse({
        ...snapshotRecord(version.snapshot),
        institutionId: membership.institutionId,
        lockVersion: 1,
      }).scenarios.map(({ id, name, input }) => ({ id, name, input }))),
  }));
  const initialSelection = resolveSandboxSelection(agents, raw);
  return <div className="flex flex-col gap-6">
    <PageHeader title="Sandbox agent" description="Jalankan draf atau versi aktif dengan grounding, policy tool, dan trace terstruktur." />
    {agents.length ? <Suspense><SandboxConsole agents={agents} initialSelection={initialSelection} onRun={runSandboxAction.bind(null, institutionSlug)} onConfirm={confirmSandboxMutationAction.bind(null, institutionSlug)} /></Suspense> : <Empty><EmptyHeader><EmptyTitle>Belum ada agent</EmptyTitle><EmptyDescription>Buat agent terlebih dahulu sebelum menjalankan sandbox.</EmptyDescription></EmptyHeader></Empty>}
  </div>;
}
