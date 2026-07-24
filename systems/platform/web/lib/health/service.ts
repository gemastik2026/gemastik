import "server-only";

import { getAiHealth } from "@/lib/ai/health";
import type { AiHealth } from "@/lib/ai/types";
import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { PlatformHealth, PlatformHealthSummary, SubsystemHealth } from "./types";

type KnowledgeCheck = { lastJobAt: string | null; oldestPendingActivityAt?: string | null; counts: Record<string, number> };
type McpCheck = { counts: Record<string, number> };
type HealthDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  now: () => Date;
  checkSupabase: () => Promise<{ latencyMs: number }>;
  checkAi: () => Promise<AiHealth>;
  checkKnowledge: () => Promise<KnowledgeCheck>;
  checkMcp: () => Promise<McpCheck>;
};

const safeCode = (error: unknown) => {
  if (typeof error !== "object" || error === null || !("code" in error)) return "CHECK_FAILED";
  const code = String(error.code).replace(/[^A-Z0-9_-]/gi, "").slice(0, 40);
  return code && !/endpoint|credential|token|content|prompt|input|response/i.test(code) ? code : "CHECK_FAILED";
};

const forbiddenMetadata = /endpoint|credential|token|content|prompt|input|response/i;
function safeModels(models: string[]) {
  return models.filter((model) => !forbiddenMetadata.test(model)).map((model) => model.slice(0, 100));
}
function projectAiHealth(health: AiHealth): AiHealth {
  switch (health.status) {
    case "healthy": return { status: "healthy", models: safeModels(health.models), dependencies: health.dependencies };
    case "model_missing": return { status: "model_missing", missingModels: safeModels(health.missingModels), models: safeModels(health.models) };
    case "tunnel_unavailable": return { status: "tunnel_unavailable", message: "Tunnel AI tidak tersedia." };
    case "ollama_unavailable": return { status: "ollama_unavailable", message: "Layanan AI tidak tersedia." };
    case "lightrag_unavailable": return { status: "lightrag_unavailable", message: "LightRAG AI tidak merespons." };
    case "lightrag_not_ready": return { status: "lightrag_not_ready", message: "LightRAG AI belum siap." };
  }
}

export function createPlatformHealthService(dependencies: HealthDependencies) {
  return async (actor: VerifiedActor): Promise<PlatformHealth> => {
    dependencies.authorize(actor);
    const startedAt = Date.now();
    const [database, ai, knowledge, mcp] = await Promise.allSettled([
      dependencies.checkSupabase(),
      dependencies.checkAi(),
      dependencies.checkKnowledge(),
      dependencies.checkMcp(),
    ]);
    const checkedAt = dependencies.now();
    const knowledgeValue = knowledge.status === "fulfilled" ? knowledge.value : null;
    const pending = knowledgeValue?.counts.pending ?? 0;
    const pendingActivity = knowledgeValue?.oldestPendingActivityAt ?? knowledgeValue?.lastJobAt;
    const stale = pending > 0 && (!pendingActivity
      || checkedAt.getTime() - new Date(pendingActivity).getTime() >= 5 * 60_000);
    const mcpCounts = mcp.status === "fulfilled" ? { ...mcp.value.counts } : {};

    return {
      checkedAt: checkedAt.toISOString(),
      supabase: database.status === "fulfilled"
        ? { status: "healthy", latencyMs: database.value.latencyMs }
        : { status: "unavailable", latencyMs: Date.now() - startedAt, code: safeCode(database.reason) },
      ai: ai.status === "fulfilled"
        ? projectAiHealth(ai.value)
        : { status: "ollama_unavailable", message: "Pemeriksaan AI gagal." },
      knowledgeWorker: knowledgeValue
        ? { status: stale ? "stale" : (knowledgeValue.counts.failed ?? 0) > 0 ? "failing" : "healthy", lastJobAt: knowledgeValue.lastJobAt, counts: { ...knowledgeValue.counts } }
        : { status: "failing", lastJobAt: null, counts: {} },
      mcp: {
        status: mcp.status === "rejected" ? "unknown" : (mcpCounts.unhealthy ?? 0) > 0 ? "degraded" : Object.keys(mcpCounts).length ? "healthy" : "unknown",
        counts: mcpCounts,
      },
    };
  };
}

async function defaultSupabaseCheck() {
  const start = Date.now();
  const { error } = await createAdminSupabase().from("institutions").select("id", { head: true, count: "exact" });
  if (error) throw error;
  return { latencyMs: Date.now() - start };
}

async function defaultKnowledgeCheck(): Promise<KnowledgeCheck> {
  const { data, error } = await createAdminSupabase().from("knowledge_jobs").select("status,created_at,available_at,started_at,completed_at");
  if (error) throw error;
  const counts: Record<string, number> = {};
  let latest: string | null = null;
  let oldestPendingActivityAt: string | null = null;
  for (const job of data) {
    counts[job.status] = (counts[job.status] ?? 0) + 1;
    const timestamp = job.completed_at ?? job.started_at ?? job.created_at;
    if (!latest || timestamp > latest) latest = timestamp;
    if (job.status === "pending") {
      const pendingActivity = job.started_at ?? job.available_at ?? job.created_at;
      if (!oldestPendingActivityAt || pendingActivity < oldestPendingActivityAt) oldestPendingActivityAt = pendingActivity;
    }
  }
  return { lastJobAt: latest, oldestPendingActivityAt, counts };
}

async function defaultMcpCheck(): Promise<McpCheck> {
  const { data, error } = await createAdminSupabase().from("mcp_connections").select("status");
  if (error) throw error;
  const counts: Record<string, number> = { healthy: 0, unhealthy: 0, unknown: 0 };
  for (const connection of data) counts[connection.status] = (counts[connection.status] ?? 0) + 1;
  return { counts };
}

export const getPlatformHealth = createPlatformHealthService({
  authorize: authorizePlatform,
  now: () => new Date(),
  checkSupabase: defaultSupabaseCheck,
  checkAi: getAiHealth,
  checkKnowledge: defaultKnowledgeCheck,
  checkMcp: defaultMcpCheck,
});

function subsystemStatus(health: SubsystemHealth): "healthy" | "degraded" | "unhealthy" {
  return health.status;
}

function overallFrom(subsystems: SubsystemHealth[]): "healthy" | "degraded" | "unhealthy" {
  if (subsystems.every((s) => s.status === "healthy")) return "healthy";
  if (subsystems.some((s) => s.status === "unhealthy")) return "unhealthy";
  return "degraded";
}

export function summarizePlatformHealth(health: PlatformHealth): PlatformHealthSummary {
  const subsystems: SubsystemHealth[] = [
    {
      name: "Supabase",
      status: health.supabase.status === "healthy" ? "healthy" : "unhealthy",
      detail: health.supabase.status === "healthy"
        ? `Latensi ${health.supabase.latencyMs} ms`
        : `Tidak tersedia${health.supabase.code ? ` (${health.supabase.code})` : ""}`,
    },
    {
      name: "AI",
      status: health.ai.status === "healthy" ? "healthy" : "degraded",
      detail: health.ai.status === "healthy"
        ? `${health.ai.models.length} model tersedia`
        : health.ai.status === "model_missing"
          ? `${health.ai.missingModels.length} model tidak ditemukan`
          : "Layanan tidak tersedia",
    },
    {
      name: "Knowledge worker",
      status: health.knowledgeWorker.status === "healthy" ? "healthy" : health.knowledgeWorker.status === "stale" ? "degraded" : "unhealthy",
      detail: health.knowledgeWorker.lastJobAt
        ? `Terakhir: ${new Date(health.knowledgeWorker.lastJobAt).toLocaleString("id-ID")}`
        : "Belum pernah berjalan",
    },
    {
      name: "MCP",
      status: health.mcp.status === "healthy" ? "healthy" : health.mcp.status === "degraded" ? "degraded" : "unhealthy",
      detail: health.mcp.status === "healthy"
        ? `${health.mcp.counts.healthy ?? 0} sehat`
        : health.mcp.status === "degraded"
          ? `${health.mcp.counts.unhealthy ?? 0} tidak sehat`
          : "Status tidak diketahui",
    },
  ];

  return {
    checkedAt: health.checkedAt,
    overall: overallFrom(subsystems),
    subsystems,
  };
}
