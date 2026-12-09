import "server-only";

import { getAiHealth } from "@/lib/ai/health";
import type { AiHealth } from "@/lib/ai/types";
import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { checkFirecrawlHealth } from "@/lib/firecrawl/health";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type {
  PlatformHealth,
  PlatformHealthSummary,
  ScrapingHealth,
  SubsystemHealth,
} from "./types";

type KnowledgeCheck = {
  lastJobAt: string | null;
  oldestPendingActivityAt?: string | null;
  expiredProcessingCount?: number;
  latestFailedAt?: string | null;
  counts: Record<string, number>;
};
type McpCheck = { counts: Record<string, number> };
type HealthDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  now: () => Date;
  checkSupabase: () => Promise<{ latencyMs: number }>;
  checkAi: () => Promise<AiHealth>;
  checkKnowledge: () => Promise<KnowledgeCheck>;
  checkMcp: () => Promise<McpCheck>;
  checkScraping: () => Promise<ScrapingHealth>;
};

const safeCode = (error: unknown) => {
  if (typeof error !== "object" || error === null || !("code" in error)) return "CHECK_FAILED";
  const code = String(error.code)
    .replace(/[^A-Z0-9_-]/gi, "")
    .slice(0, 40);
  return code && !/endpoint|credential|token|content|prompt|input|response/i.test(code)
    ? code
    : "CHECK_FAILED";
};

const forbiddenMetadata = /endpoint|credential|token|content|prompt|input|response/i;
function safeModels(models: string[]) {
  return models
    .filter((model) => !forbiddenMetadata.test(model))
    .map((model) => model.slice(0, 100));
}
function projectAiHealth(health: AiHealth): AiHealth {
  switch (health.status) {
    case "healthy":
      return {
        status: "healthy",
        models: safeModels(health.models),
        dependencies: health.dependencies,
      };
    case "model_missing":
      return {
        status: "model_missing",
        missingModels: safeModels(health.missingModels),
        models: safeModels(health.models),
      };
    case "tunnel_unavailable":
      return { status: "tunnel_unavailable", message: "Tunnel SSH AI tidak tersedia." };
    case "ollama_unavailable":
      return { status: "ollama_unavailable", message: "Layanan AI tidak tersedia." };
    case "lightrag_unavailable":
      return { status: "lightrag_unavailable", message: "LightRAG AI tidak merespons." };
    case "lightrag_not_ready":
      return { status: "lightrag_not_ready", message: "LightRAG AI belum siap." };
  }
}

export function createPlatformHealthService(dependencies: HealthDependencies) {
  return async (actor: VerifiedActor): Promise<PlatformHealth> => {
    dependencies.authorize(actor);
    const startedAt = Date.now();
    const [database, ai, knowledge, mcp, scraping] = await Promise.allSettled([
      dependencies.checkSupabase(),
      dependencies.checkAi(),
      dependencies.checkKnowledge(),
      dependencies.checkMcp(),
      dependencies.checkScraping(),
    ]);
    const checkedAt = dependencies.now();
    const knowledgeValue = knowledge.status === "fulfilled" ? knowledge.value : null;
    const pending = knowledgeValue?.counts.pending ?? 0;
    const pendingActivity = knowledgeValue?.oldestPendingActivityAt ?? knowledgeValue?.lastJobAt;
    const pendingAge = pendingActivity
      ? checkedAt.getTime() - new Date(pendingActivity).getTime()
      : null;
    const stale =
      (pending > 0 && (pendingAge === null || pendingAge >= 5 * 60_000)) ||
      (knowledgeValue?.expiredProcessingCount ?? 0) > 0;
    const failedAge = knowledgeValue?.latestFailedAt
      ? checkedAt.getTime() - new Date(knowledgeValue.latestFailedAt).getTime()
      : null;
    const recentlyFailed = failedAge !== null && failedAge >= 0 && failedAge < 5 * 60_000;
    const mcpCounts = mcp.status === "fulfilled" ? { ...mcp.value.counts } : {};

    return {
      checkedAt: checkedAt.toISOString(),
      supabase:
        database.status === "fulfilled"
          ? { status: "healthy", latencyMs: database.value.latencyMs }
          : {
              status: "unavailable",
              latencyMs: Date.now() - startedAt,
              code: safeCode(database.reason),
            },
      ai:
        ai.status === "fulfilled"
          ? projectAiHealth(ai.value)
          : { status: "ollama_unavailable", message: "Pemeriksaan AI gagal." },
      knowledgeWorker: knowledgeValue
        ? {
            status: stale ? "stale" : recentlyFailed ? "failing" : "healthy",
            lastJobAt: knowledgeValue.lastJobAt,
            counts: { ...knowledgeValue.counts },
          }
        : { status: "failing", lastJobAt: null, counts: {} },
      mcp: {
        status:
          mcp.status === "rejected"
            ? "unknown"
            : mcpCounts.unhealthy > 0
              ? "degraded"
              : Object.keys(mcpCounts).length
                ? "healthy"
                : "unknown",
        counts: mcpCounts,
      },
      scraping:
        scraping.status === "fulfilled"
          ? scraping.value
          : {
              firecrawl: { status: "unhealthy" },
              scrapingWorker: { status: "unknown", lastHeartbeatAt: null },
              candidateQueue: { status: "unknown", depth: 0 },
              promotionQueue: { status: "unknown", depth: 0 },
            },
    };
  };
}

async function defaultSupabaseCheck() {
  const start = Date.now();
  const { error } = await createAdminSupabase()
    .from("institutions")
    .select("id", { head: true, count: "exact" });
  if (error) throw error;
  return { latencyMs: Date.now() - start };
}

async function defaultKnowledgeCheck(): Promise<KnowledgeCheck> {
  const { data, error } = await createAdminSupabase()
    .from("knowledge_jobs")
    .select("status,created_at,available_at,started_at,completed_at,lease_expires_at");
  if (error) throw error;
  const counts: Record<string, number> = {};
  let latest: string | null = null;
  let oldestPendingActivityAt: string | null = null;
  let expiredProcessingCount = 0;
  let latestFailedAt: string | null = null;
  const now = Date.now();
  for (const job of data) {
    counts[job.status] = (counts[job.status] ?? 0) + 1;
    const timestamp = job.completed_at ?? job.started_at ?? job.created_at;
    if (!latest || timestamp > latest) latest = timestamp;
    if (job.status === "pending") {
      const pendingActivity = job.started_at ?? job.available_at;
      if (!oldestPendingActivityAt || pendingActivity < oldestPendingActivityAt)
        oldestPendingActivityAt = pendingActivity;
    }
    if (
      job.status === "processing" &&
      (!job.lease_expires_at || new Date(job.lease_expires_at).getTime() <= now)
    ) {
      expiredProcessingCount += 1;
    }
    if (job.status === "failed" && (!latestFailedAt || timestamp > latestFailedAt))
      latestFailedAt = timestamp;
  }
  return {
    lastJobAt: latest,
    oldestPendingActivityAt,
    expiredProcessingCount,
    latestFailedAt,
    counts,
  };
}

async function safeCount(table: string, filter?: Record<string, unknown>): Promise<number> {
  try {
    const supabase = createAdminSupabase();
    let q = supabase.from(table as never).select("id", { head: true, count: "exact" });
    if (filter) {
      for (const [key, value] of Object.entries(filter)) {
        q = q.eq(key as never, value as never);
      }
    }
    const result = await q;
    return result.count ?? 0;
  } catch {
    return 0;
  }
}

async function safeHeartbeat(): Promise<string | null> {
  try {
    const supabase = createAdminSupabase();
    const result = await supabase
      .from("web_scrape_workers" as never)
      .select("last_heartbeat_at")
      .order("last_heartbeat_at" as never, { ascending: false })
      .limit(1);
    if (result.data?.length)
      return (result.data[0] as Record<string, string | null>).last_heartbeat_at ?? null;
    return null;
  } catch {
    return null;
  }
}

async function defaultScrapingCheck(): Promise<ScrapingHealth> {
  const [firecrawl, lastHeartbeatAt, candidateDepth, promotionDepth] = await Promise.all([
    checkFirecrawlHealth(),
    safeHeartbeat(),
    safeCount("web_scrape_candidates", { state: "discovered" }),
    safeCount("web_scrape_candidates", { state: "ready_for_review" }),
  ]);

  const now = Date.now();
  const workerStatus: "healthy" | "stale" | "unknown" = lastHeartbeatAt
    ? now - new Date(lastHeartbeatAt).getTime() < 2 * 60_000
      ? "healthy"
      : "stale"
    : "unknown";

  return {
    firecrawl,
    scrapingWorker: { status: workerStatus, lastHeartbeatAt },
    candidateQueue: {
      status: candidateDepth > 50 ? "backlogged" : "healthy",
      depth: candidateDepth,
    },
    promotionQueue: {
      status: promotionDepth > 50 ? "backlogged" : "healthy",
      depth: promotionDepth,
    },
  };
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
  checkScraping: defaultScrapingCheck,
});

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
      detail:
        health.supabase.status === "healthy"
          ? `Latensi ${String(health.supabase.latencyMs)} ms`
          : `Tidak tersedia${health.supabase.code ? ` (${health.supabase.code})` : ""}`,
    },
    {
      name: "AI",
      status: health.ai.status === "healthy" ? "healthy" : "degraded",
      detail:
        health.ai.status === "healthy"
          ? `${String(health.ai.models.length)} model tersedia`
          : health.ai.status === "model_missing"
            ? `${String(health.ai.missingModels.length)} model tidak ditemukan`
            : "Layanan tidak tersedia",
    },
    {
      name: "Knowledge worker",
      status:
        health.knowledgeWorker.status === "healthy"
          ? "healthy"
          : health.knowledgeWorker.status === "stale"
            ? "degraded"
            : "unhealthy",
      detail: health.knowledgeWorker.lastJobAt
        ? `Terakhir: ${new Date(health.knowledgeWorker.lastJobAt).toLocaleString("id-ID")}`
        : "Belum pernah berjalan",
    },
    {
      name: "MCP",
      status: health.mcp.status === "healthy" ? "healthy" : "degraded",
      detail:
        health.mcp.status === "healthy"
          ? `${String(health.mcp.counts.healthy)} sehat`
          : health.mcp.status === "degraded"
            ? `${String(health.mcp.counts.unhealthy)} tidak sehat`
            : "Belum ada data koneksi",
    },
    {
      name: "Firecrawl",
      status: health.scraping.firecrawl.status === "healthy" ? "healthy" : "degraded",
      detail: health.scraping.firecrawl.status === "healthy" ? "Tersedia" : "Tidak tersedia",
    },
    {
      name: "Scraping worker",
      status:
        health.scraping.scrapingWorker.status === "healthy"
          ? "healthy"
          : health.scraping.scrapingWorker.status === "stale"
            ? "degraded"
            : "unhealthy",
      detail: health.scraping.scrapingWorker.lastHeartbeatAt
        ? `Detak jantung: ${new Date(health.scraping.scrapingWorker.lastHeartbeatAt).toLocaleString("id-ID")}`
        : "Belum pernah berjalan",
    },
    {
      name: "Candidate queue",
      status: health.scraping.candidateQueue.status === "healthy" ? "healthy" : "degraded",
      detail: `${String(health.scraping.candidateQueue.depth)} antrean`,
    },
    {
      name: "Promotion queue",
      status: health.scraping.promotionQueue.status === "healthy" ? "healthy" : "degraded",
      detail: `${String(health.scraping.promotionQueue.depth)} antrean`,
    },
  ];

  return {
    checkedAt: health.checkedAt,
    overall: overallFrom(subsystems),
    subsystems,
  };
}
