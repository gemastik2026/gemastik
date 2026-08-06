import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { sanitizeAuditMetadata } from "@/lib/audit/sanitize";
import { areRequiredScenariosReady } from "./readiness";

type OverviewAgent = {
  id: string;
  name: string;
  identityComplete: boolean;
  activeSkillCount: number;
  requiredScenariosReady: boolean;
};

type OverviewInput = {
  institutionName: string;
  institutionSlug: string;
  agents: OverviewAgent[];
  skills: Array<{ publication_status: string; archived_at: string | null }>;
  knowledge: Array<{ status: "pending" | "processing" | "ready" | "failed" }>;
  connections: Array<{ status: "healthy" | "unhealthy" | "unknown" }>;
  activity: Array<{
    id: number;
    action: string;
    objectType: string;
    result: string;
    createdAt: string;
    metadata: Record<string, unknown>;
  }>;
};

export type WorkspaceOverviewViewModel = {
  institutionName: string;
  mode: "onboarding" | "operational";
  progress: { completed: number; total: number };
  nextAction: { label: string; href: string } | null;
  blockers: Array<{ label: string; href: string }>;
  skillCounts: { published: number; unpublished: number; archived: number };
  knowledgeCounts: { ready: number; processing: number; failed: number };
  connectionCounts: { healthy: number; degraded: number; unknown: number };
  activity: OverviewInput["activity"];
};

function countBy<T extends string>(values: T[]) {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

export function buildWorkspaceOverview(input: OverviewInput): WorkspaceOverviewViewModel {
  const base = `/workspace/${input.institutionSlug}`;
  const unconfiguredAgent = input.agents.find((agent) => !agent.identityComplete || agent.activeSkillCount === 0);
  const scenarioBlockedAgent = input.agents.find((agent) => !agent.requiredScenariosReady);
  const configured = input.agents.length > 0 && !unconfiguredAgent;
  const knowledgeReady = input.knowledge.some((source) => source.status === "ready");
  const mcpHealthy = input.connections.length > 0 && input.connections.every((connection) => connection.status === "healthy");
  const scenariosReady = input.agents.length > 0 && input.agents.every((agent) => agent.requiredScenariosReady);
  const prerequisites = [configured, knowledgeReady, mcpHealthy, scenariosReady];
  const blockers = [
    ...(!input.agents.length ? [{ label: "Invariant agent workspace bermasalah", href: `${base}/agent` }] : []),
    ...(unconfiguredAgent ? [{ label: `${unconfiguredAgent.name} belum lengkap`, href: `${base}/agent/${unconfiguredAgent.id}` }] : []),
    ...(!knowledgeReady ? [{ label: "Belum ada knowledge siap", href: `${base}/knowledge` }] : []),
    ...(!mcpHealthy ? [{ label: "Koneksi MCP belum seluruhnya sehat", href: `${base}/mcp` }] : []),
    ...(scenarioBlockedAgent ? [{ label: `Skenario wajib ${scenarioBlockedAgent.name} perlu dijalankan`, href: `${base}/sandbox?agentId=${scenarioBlockedAgent.id}&target=draft` }] : []),
  ];
  const nextAction = !input.agents.length
    ? { label: "Periksa Agent & Skill", href: `${base}/agent` }
    : unconfiguredAgent
      ? { label: `Lengkapi ${unconfiguredAgent.name}`, href: `${base}/agent/${unconfiguredAgent.id}` }
      : !knowledgeReady
        ? { label: "Tambahkan knowledge resmi", href: `${base}/knowledge` }
        : !mcpHealthy
          ? { label: "Pulihkan integrasi MCP", href: `${base}/mcp` }
          : scenarioBlockedAgent
            ? { label: `Jalankan skenario ${scenarioBlockedAgent.name}`, href: `${base}/sandbox?agentId=${scenarioBlockedAgent.id}&target=draft` }
            : blockers[0] ? { label: blockers[0].label, href: blockers[0].href } : null;

  const published = input.skills.filter((s) => s.publication_status === "published").length;
  const unpublished = input.skills.filter((s) => s.publication_status === "unpublished" && s.archived_at === null).length;
  const archived = input.skills.filter((s) => s.archived_at !== null).length;
  const hasPublishedSkill = published > 0;

  const knowledgeCounts = countBy(input.knowledge.map((source) => source.status));
  const connectionCounts = countBy(input.connections.map((connection) => connection.status === "unhealthy" ? "degraded" : connection.status));
  return {
    institutionName: input.institutionName,
    mode: hasPublishedSkill ? "operational" : "onboarding",
    progress: { completed: prerequisites.filter(Boolean).length, total: prerequisites.length },
    nextAction,
    blockers,
    skillCounts: { published, unpublished, archived },
    knowledgeCounts: { ready: knowledgeCounts.ready ?? 0, processing: (knowledgeCounts.pending ?? 0) + (knowledgeCounts.processing ?? 0), failed: knowledgeCounts.failed ?? 0 },
    connectionCounts: { healthy: connectionCounts.healthy ?? 0, degraded: connectionCounts.degraded ?? 0, unknown: connectionCounts.unknown ?? 0 },
    activity: input.activity,
  };
}

export async function getWorkspaceOverview({
  institutionId,
  institutionName,
  institutionSlug,
}: {
  institutionId: string;
  institutionName: string;
  institutionSlug: string;
}) {
  const supabase = createAdminSupabase();
  const { data: knowledgeSpace, error: knowledgeSpaceError } = await supabase
    .from("knowledge_spaces")
    .select("id")
    .eq("owner_scope", "institution")
    .eq("institution_id", institutionId)
    .maybeSingle();
  if (knowledgeSpaceError) throw new Error("Ringkasan workspace tidak dapat dimuat.");

  const knowledgeSpaceId = knowledgeSpace?.id ?? null;
  const [agentsResult, skillsResult, knowledgeResult, connectionsResult, scenariosResult, activityResult] = await Promise.all([
    supabase.from("agents").select("id,name,description,instructions,fallback_message,updated_at").eq("institution_id", institutionId).order("updated_at", { ascending: false }),
    supabase.from("skills").select("id,agent_id,publication_status,archived_at").eq("institution_id", institutionId),
    knowledgeSpaceId
      ? supabase.from("knowledge_sources").select("status").eq("knowledge_space_id", knowledgeSpaceId).eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    supabase.from("mcp_connections").select("status").eq("institution_id", institutionId),
    supabase.from("agent_test_scenarios").select("id,agent_id,is_required,last_run_id,sandbox_runs!agent_test_scenarios_last_run_fk(id,scenario_id,agent_id,status,target,created_at)").eq("institution_id", institutionId).eq("is_required", true),
    supabase.from("audit_events").select("id,action,object_type,result,created_at,metadata").eq("institution_id", institutionId).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(8),
  ]);
  const failure = [agentsResult, skillsResult, knowledgeResult, connectionsResult, scenariosResult, activityResult]
    .find((result) => result.error)?.error;
  if (failure) throw new Error("Ringkasan workspace tidak dapat dimuat.");
  const skills = skillsResult.data ?? [];
  const scenarios = scenariosResult.data ?? [];
  const agents = (agentsResult.data ?? []).map((agent) => {
    const required = scenarios.filter((scenario) => scenario.agent_id === agent.id).map((scenario) => ({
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
    }));
    return {
      id: agent.id,
      name: agent.name,
      identityComplete: [agent.name, agent.description, agent.instructions, agent.fallback_message].every((value) => value.trim().length > 0),
      activeSkillCount: skills.filter((skill) => (
        skill.agent_id === agent.id
        && skill.publication_status === "published"
        && skill.archived_at === null
      )).length,
      requiredScenariosReady: areRequiredScenariosReady({ id: agent.id, updatedAt: agent.updated_at }, required),
    };
  });
  return buildWorkspaceOverview({
    institutionName,
    institutionSlug,
    agents,
    skills,
    knowledge: (knowledgeResult.data ?? []).filter((row): row is { status: "pending" | "processing" | "ready" | "failed" } => ["pending", "processing", "ready", "failed"].includes(row.status as string)),
    connections: connectionsResult.data ?? [],
    activity: (activityResult.data ?? []).map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type,
      result: event.result,
      createdAt: event.created_at,
      metadata: sanitizeAuditMetadata((event.metadata ?? {}) as Record<string, unknown>),
    })),
  });
}
