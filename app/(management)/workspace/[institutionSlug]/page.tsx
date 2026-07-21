import { OnboardingChecklist } from "@/components/admin/onboarding-checklist";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createServerSupabase } from "@/lib/supabase/server";
import { areAllMcpConnectionsHealthy, areRequiredScenariosReady } from "@/lib/workspace/readiness";

export default async function WorkspaceSummaryPage({ params }: { params: Promise<{ institutionSlug: string }> }) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const institutionId = membership.institutionId;
  const supabase = await createServerSupabase();
  const [agentsResult, skillsResult, knowledgeResult, connectionsResult, toolsResult, scenariosResult, versionsResult] = await Promise.all([
    supabase.from("agents").select("id,name,description,instructions,fallback_message,lock_version,active_version_id,updated_at").eq("institution_id", institutionId).order("created_at").limit(1).maybeSingle(),
    supabase.from("skills").select("id", { count: "exact", head: true }).eq("institution_id", institutionId).eq("is_active", true),
    supabase.from("knowledge_sources").select("id", { count: "exact", head: true }).eq("institution_id", institutionId).eq("status", "ready").eq("is_active", true),
    supabase.from("mcp_connections").select("status").eq("institution_id", institutionId),
    supabase.from("mcp_tools").select("id", { count: "exact", head: true }).eq("institution_id", institutionId).eq("is_active", true),
    supabase.from("agent_test_scenarios").select("id,agent_id,is_required,last_run_id,sandbox_runs!agent_test_scenarios_last_run_fk(id,scenario_id,agent_id,status,target,created_at)").eq("institution_id", institutionId).eq("is_required", true),
    supabase.from("agent_versions").select("id,version_number").eq("institution_id", institutionId).order("version_number", { ascending: false }),
  ]);
  const error = [agentsResult, skillsResult, knowledgeResult, connectionsResult, toolsResult, scenariosResult, versionsResult].find((result) => result.error)?.error;
  if (error) throw new Error("Ringkasan workspace tidak dapat dimuat.");
  const agent = agentsResult.data;
  const activeVersion = versionsResult.data?.find((version) => version.id === agent?.active_version_id) ?? null;
  const required = scenariosResult.data ?? [];
  const connections = connectionsResult.data ?? [];
  const healthyConnections = connections.filter((connection) => connection.status === "healthy").length;
  const requiredScenariosReady = agent ? areRequiredScenariosReady(
    { id: agent.id, updatedAt: agent.updated_at },
    required.filter((scenario) => scenario.agent_id === agent.id).map((scenario) => ({
      id: scenario.id,
      agentId: scenario.agent_id,
      required: scenario.is_required,
      lastRunId: scenario.last_run_id,
      run: scenario.sandbox_runs ? {
        id: scenario.sandbox_runs.id,
        scenarioId: scenario.sandbox_runs.scenario_id,
        agentId: scenario.sandbox_runs.agent_id,
        status: scenario.sandbox_runs.status,
        target: scenario.sandbox_runs.target,
        createdAt: scenario.sandbox_runs.created_at,
      } : null,
    })),
  ) : false;
  const identityComplete = Boolean(agent?.name.trim() && agent.description.trim() && agent.instructions.trim() && agent.fallback_message.trim());
  const items = [
    { label: "Identitas agent", complete: identityComplete, href: agent ? `/agent/${agent.id}` : "/agent" },
    { label: "Skill aktif", complete: (skillsResult.count ?? 0) > 0, href: agent ? `/agent/${agent.id}` : "/agent" },
    { label: "Knowledge siap", complete: (knowledgeResult.count ?? 0) > 0, href: "/knowledge" },
    { label: "Semua MCP sehat", complete: areAllMcpConnectionsHealthy(connections), href: "/mcp" },
    { label: "Tes wajib", complete: requiredScenariosReady, href: "/sandbox" },
    { label: "Versi aktif", complete: Boolean(activeVersion), href: "/versions" },
  ];
  return <div className="flex flex-col gap-6"><PageHeader title="Ringkasan workspace" description={`Status onboarding ${membership.institutionName}.`} /><div className="grid gap-4 md:grid-cols-2"><Card><CardHeader><CardTitle>{agent?.name ?? "Belum ada agent"}</CardTitle><CardDescription>Metadata draft dan publikasi saat ini.</CardDescription></CardHeader><CardContent className="flex flex-col gap-2"><p>Versi lock draft: {agent?.lock_version ?? "—"}</p><p>Versi aktif: {activeVersion?.version_number ?? "Belum dipublikasikan"}</p></CardContent></Card><Card><CardHeader><CardTitle>Integrasi dan sumber</CardTitle><CardDescription>Jumlah metadata siap pakai.</CardDescription></CardHeader><CardContent className="flex flex-col gap-2"><p>Knowledge siap: {knowledgeResult.count ?? 0}</p><p>Koneksi MCP sehat: {healthyConnections} dari {connections.length}</p><p>Tool MCP aktif: {toolsResult.count ?? 0}</p></CardContent></Card></div><OnboardingChecklist institutionSlug={institutionSlug} items={items} /></div>;
}
