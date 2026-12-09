import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { SummaryActivityItem } from "@/lib/management/summary";

type OverviewAgent = {
  id: string;
  name: string;
  identityComplete: boolean;
  activeSkillCount: number;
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
  activity: Array<Omit<SummaryActivityItem, "ownerLabel">>;
};

function isCountKey<K extends string>(keys: readonly K[], value: string): value is K {
  return (keys as readonly string[]).includes(value);
}

function countBy<K extends string>(
  values: readonly string[],
  keys: readonly K[],
): Record<K, number> {
  const counts = Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
  for (const value of values) {
    if (isCountKey(keys, value)) counts[value] += 1;
  }
  return counts;
}

export function buildWorkspaceOverview(input: OverviewInput): WorkspaceOverviewViewModel {
  const base = `/workspace/${input.institutionSlug}`;
  const unconfiguredAgent = input.agents.find((agent) => agent.activeSkillCount === 0);
  const configured = input.agents.length > 0 && !unconfiguredAgent;
  const knowledgeReady = input.knowledge.some((source) => source.status === "ready");
  const mcpHealthy =
    input.connections.length > 0 &&
    input.connections.every((connection) => connection.status === "healthy");
  const prerequisites = [configured, knowledgeReady, mcpHealthy];
  const blockers = [
    ...(!input.agents.length
      ? [{ label: "Invariant workspace belum siap", href: `${base}/skills` }]
      : []),
    ...(unconfiguredAgent ? [{ label: "Lengkapi Skills", href: `${base}/skills` }] : []),
    ...(!knowledgeReady ? [{ label: "Belum ada knowledge siap", href: `${base}/knowledge` }] : []),
    ...(!mcpHealthy ? [{ label: "Koneksi MCP belum seluruhnya sehat", href: `${base}/mcp` }] : []),
  ];
  const nextAction = !input.agents.length
    ? { label: "Periksa Skills", href: `${base}/skills` }
    : unconfiguredAgent
      ? { label: `Lengkapi Skills`, href: `${base}/skills` }
      : !knowledgeReady
        ? { label: "Tambahkan knowledge resmi", href: `${base}/knowledge` }
        : !mcpHealthy
          ? { label: "Pulihkan integrasi MCP", href: `${base}/mcp` }
          : blockers[0]
            ? { label: blockers[0].label, href: blockers[0].href }
            : null;

  const published = input.skills.filter((s) => s.publication_status === "published").length;
  const unpublished = input.skills.filter(
    (s) => s.publication_status === "unpublished" && s.archived_at === null,
  ).length;
  const archived = input.skills.filter((s) => s.archived_at !== null).length;
  const hasPublishedSkill = published > 0;

  const knowledgeCounts = countBy(
    input.knowledge.map((source) => source.status),
    ["ready", "pending", "processing", "failed"] as const,
  );
  const connectionCounts = countBy(
    input.connections.map((connection) =>
      connection.status === "unhealthy" ? "degraded" : connection.status,
    ),
    ["healthy", "degraded", "unknown"] as const,
  );
  return {
    institutionName: input.institutionName,
    mode: hasPublishedSkill ? "operational" : "onboarding",
    progress: { completed: prerequisites.filter(Boolean).length, total: prerequisites.length },
    nextAction,
    blockers,
    skillCounts: { published, unpublished, archived },
    knowledgeCounts: {
      ready: knowledgeCounts.ready,
      processing: knowledgeCounts.pending + knowledgeCounts.processing,
      failed: knowledgeCounts.failed,
    },
    connectionCounts: {
      healthy: connectionCounts.healthy,
      degraded: connectionCounts.degraded,
      unknown: connectionCounts.unknown,
    },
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
  void institutionId;
  const base = `/api/workspaces/${institutionSlug}`;
  const [agentResult, skillsResult, knowledgeResult, connectionsResult, activityResult] =
    await Promise.all([
      apiServerRequest<{
        agent: {
          id: string;
          name: string;
          description: string;
          instructions: string;
          fallback_message: string;
        };
      }>(`${base}/agent`),
      apiServerRequest<{
        skills: Array<{
          agentId: string;
          publicationStatus: string;
          archivedAt: string | null;
        }>;
      }>(`${base}/skills`),
      apiServerRequest<{
        sources: Array<{ status: "pending" | "processing" | "ready" | "failed" }>;
      }>(`${base}/knowledge`),
      apiServerRequest<{ connections: Array<{ status: "healthy" | "unhealthy" | "unknown" }> }>(
        `${base}/mcp/connections`,
      ),
      apiServerRequest<{
        events: Array<{
          id: number;
          action: string;
          target_type?: string | null;
          object_type?: string | null;
          result: string;
          created_at: string;
        }>;
      }>(`${base}/audit?limit=8`),
    ]);
  if (
    !agentResult.ok ||
    !skillsResult.ok ||
    !knowledgeResult.ok ||
    !connectionsResult.ok ||
    !activityResult.ok
  ) {
    throw new Error("Ringkasan workspace tidak dapat dimuat.");
  }

  const agent = agentResult.data?.agent;
  const skills = skillsResult.data?.skills ?? [];
  const agents = agent
    ? [
        {
          id: agent.id,
          name: agent.name,
          identityComplete: [
            agent.name,
            agent.description,
            agent.instructions,
            agent.fallback_message,
          ].every((value) => value.trim().length > 0),
          activeSkillCount: skills.filter(
            (skill) =>
              skill.agentId === GLOBAL_AGENT_ID &&
              skill.publicationStatus === "published" &&
              skill.archivedAt === null,
          ).length,
        },
      ]
    : [];

  return buildWorkspaceOverview({
    institutionName,
    institutionSlug,
    agents,
    skills: skills.map((skill) => ({
      publication_status: skill.publicationStatus,
      archived_at: skill.archivedAt,
    })),
    knowledge: (knowledgeResult.data?.sources ?? []).filter(
      (row): row is { status: "pending" | "processing" | "ready" | "failed" } =>
        ["pending", "processing", "ready", "failed"].includes(row.status),
    ),
    connections: connectionsResult.data?.connections ?? [],
    activity: (activityResult.data?.events ?? []).map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type ?? event.target_type ?? "unknown",
      result: event.result,
      createdAt: event.created_at,
    })),
  });
}
