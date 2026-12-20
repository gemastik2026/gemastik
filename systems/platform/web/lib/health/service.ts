import "server-only";

import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { getAiHealth } from "@/lib/ai/health";
import type { AiHealth } from "@/lib/ai/types";
import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { checkFirecrawlHealth } from "@/lib/firecrawl/health";
import type {
  ComponentHealth,
  PlatformHealth,
  PlatformHealthSummary,
  ScrapingHealth,
  SubsystemHealth,
} from "./types";

export type PlatformDiagnostics = {
  checkedAt: string;
  knowledgeWorker: {
    available: boolean;
    lastJobAt: string | null;
    oldestPendingActivityAt: string | null;
    expiredProcessingCount: number;
    latestFailedAt: string | null;
    counts: Record<string, number>;
  };
  mcp: { available: boolean; counts: Record<string, number> };
  scraping: {
    available: boolean;
    lastHeartbeatAt: string | null;
    candidateQueueDepth: number;
    promotionQueueDepth: number;
  };
};

type ApiHealth = {
  status: string;
  database: "ok" | "unavailable";
  databaseLatencyMs?: number | undefined;
  storage: "ok" | "unavailable";
  storageLatencyMs?: number | undefined;
  latencyMs?: number | undefined;
};

type HealthDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  now: () => Date;
  checkApi: () => Promise<{
    database: { status: "healthy" | "unavailable"; latencyMs: number };
    storage: { status: "healthy" | "unavailable"; latencyMs: number };
  }>;
  checkAi: () => Promise<AiHealth>;
  checkDiagnostics: () => Promise<PlatformDiagnostics>;
  checkFirecrawl: () => Promise<ScrapingHealth["firecrawl"]>;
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
      return {
        status: "tunnel_unavailable",
        message: "Tunnel SSH AI tidak tersedia.",
      };
    case "ollama_unavailable":
      return {
        status: "ollama_unavailable",
        message: "Layanan AI tidak tersedia.",
      };
    case "lightrag_unavailable":
      return {
        status: "lightrag_unavailable",
        message: "LightRAG AI tidak merespons.",
      };
    case "lightrag_not_ready":
      return {
        status: "lightrag_not_ready",
        message: "LightRAG AI belum siap.",
      };
  }
}

function componentHealth(
  value: { status: "healthy" | "unavailable"; latencyMs: number } | null,
  fallbackLatencyMs: number,
  code?: string,
): ComponentHealth {
  if (!value)
    return {
      status: "unavailable",
      latencyMs: fallbackLatencyMs,
      code: code ?? "CHECK_FAILED",
    };
  return value.status === "healthy"
    ? { status: "healthy", latencyMs: value.latencyMs }
    : { status: "unavailable", latencyMs: value.latencyMs };
}

function diagnosticsFallback(now: Date): PlatformDiagnostics {
  return {
    checkedAt: now.toISOString(),
    knowledgeWorker: {
      available: false,
      lastJobAt: null,
      oldestPendingActivityAt: null,
      expiredProcessingCount: 0,
      latestFailedAt: null,
      counts: {},
    },
    mcp: { available: false, counts: {} },
    scraping: {
      available: false,
      lastHeartbeatAt: null,
      candidateQueueDepth: 0,
      promotionQueueDepth: 0,
    },
  };
}

function projectScraping(
  diagnostics: PlatformDiagnostics,
  firecrawl: ScrapingHealth["firecrawl"],
  now: Date,
): ScrapingHealth {
  const lastHeartbeatAt = diagnostics.scraping.available
    ? diagnostics.scraping.lastHeartbeatAt
    : null;
  const workerStatus: "healthy" | "stale" | "unknown" = lastHeartbeatAt
    ? now.getTime() - new Date(lastHeartbeatAt).getTime() < 2 * 60_000
      ? "healthy"
      : "stale"
    : "unknown";
  const candidateDepth = diagnostics.scraping.available
    ? diagnostics.scraping.candidateQueueDepth
    : 0;
  const promotionDepth = diagnostics.scraping.available
    ? diagnostics.scraping.promotionQueueDepth
    : 0;
  const queueStatus = diagnostics.scraping.available ? "healthy" : "unknown";
  return {
    firecrawl,
    scrapingWorker: { status: workerStatus, lastHeartbeatAt },
    candidateQueue: {
      status: candidateDepth > 50 ? "backlogged" : queueStatus,
      depth: candidateDepth,
    },
    promotionQueue: {
      status: promotionDepth > 50 ? "backlogged" : queueStatus,
      depth: promotionDepth,
    },
  };
}

export function createPlatformHealthService(dependencies: HealthDependencies) {
  return async (actor: VerifiedActor): Promise<PlatformHealth> => {
    dependencies.authorize(actor);
    const startedAt = Date.now();
    const [api, ai, diagnostics, firecrawl] = await Promise.allSettled([
      dependencies.checkApi(),
      dependencies.checkAi(),
      dependencies.checkDiagnostics(),
      dependencies.checkFirecrawl(),
    ]);
    const checkedAt = dependencies.now();
    const apiValue = api.status === "fulfilled" ? api.value : null;
    const diagnosticsValue =
      diagnostics.status === "fulfilled" ? diagnostics.value : diagnosticsFallback(checkedAt);

    const knowledgeValue = diagnosticsValue.knowledgeWorker.available
      ? diagnosticsValue.knowledgeWorker
      : null;

    const knowledgeAvailable = diagnosticsValue.knowledgeWorker.available;
    const pending = knowledgeValue?.counts["pending"] ?? 0;
    const pendingActivity = knowledgeValue?.oldestPendingActivityAt ?? knowledgeValue?.lastJobAt;
    const pendingAge = pendingActivity
      ? checkedAt.getTime() - new Date(pendingActivity).getTime()
      : null;
    const stale =
      knowledgeAvailable &&
      ((pending > 0 && (pendingAge === null || pendingAge >= 5 * 60_000)) ||
        (knowledgeValue?.expiredProcessingCount ?? 0) > 0);
    const failedAge =
      knowledgeAvailable && knowledgeValue?.latestFailedAt
        ? checkedAt.getTime() - new Date(knowledgeValue.latestFailedAt).getTime()
        : null;
    const recentlyFailed = failedAge !== null && failedAge >= 0 && failedAge < 5 * 60_000;
    const mcpCounts = diagnosticsValue.mcp.available
      ? { ...requiredValue_(diagnosticsValue.mcp.counts) }
      : {};
    const firecrawlValue =
      firecrawl.status === "fulfilled" ? firecrawl.value : { status: "unhealthy" as const };

    return {
      checkedAt: checkedAt.toISOString(),
      database: componentHealth(
        apiValue?.database ?? null,
        Date.now() - startedAt,
        api.status === "rejected" ? safeCode(api.reason) : undefined,
      ),
      storage: componentHealth(
        apiValue?.storage ?? null,
        Date.now() - startedAt,
        api.status === "rejected" ? safeCode(api.reason) : undefined,
      ),
      ai:
        ai.status === "fulfilled"
          ? projectAiHealth(ai.value)
          : { status: "ollama_unavailable", message: "Pemeriksaan AI gagal." },
      knowledgeWorker: knowledgeAvailable
        ? {
            status: stale ? "stale" : recentlyFailed ? "failing" : "healthy",
            lastJobAt: knowledgeValue?.lastJobAt ?? null,
            counts: { ...(knowledgeValue?.counts ?? {}) },
          }
        : { status: "failing", lastJobAt: null, counts: {} },
      mcp: {
        status: !diagnosticsValue.mcp.available
          ? "unknown"
          : requiredValue(mcpCounts["unhealthy"]) > 0
            ? "degraded"
            : Object.keys(mcpCounts).length
              ? "healthy"
              : "unknown",
        counts: mcpCounts,
      },
      scraping: projectScraping(diagnosticsValue, firecrawlValue, checkedAt),
    };
  };
}

const apiHealthSchema: z.ZodType<ApiHealth> = z.object({
  status: z.string(),
  database: z.enum(["ok", "unavailable"]),
  databaseLatencyMs: z.number().optional(),
  storage: z.enum(["ok", "unavailable"]),
  storageLatencyMs: z.number().optional(),
  latencyMs: z.number().optional(),
});
const platformDiagnosticsSchema: z.ZodType<PlatformDiagnostics> = z.object({
  checkedAt: z.string(),
  knowledgeWorker: z.object({
    available: z.boolean(),
    lastJobAt: z.string().nullable(),
    oldestPendingActivityAt: z.string().nullable(),
    expiredProcessingCount: z.number(),
    latestFailedAt: z.string().nullable(),
    counts: z.record(z.string(), z.number()),
  }),
  mcp: z.object({
    available: z.boolean(),
    counts: z.record(z.string(), z.number()),
  }),
  scraping: z.object({
    available: z.boolean(),
    lastHeartbeatAt: z.string().nullable(),
    candidateQueueDepth: z.number(),
    promotionQueueDepth: z.number(),
  }),
});

async function defaultApiCheck() {
  const result = await apiServerRequestData("/api/health", apiHealthSchema);
  if (!result.data) {
    throw Object.assign(new Error("API unavailable"), {
      code: result.error ?? "API_UNAVAILABLE",
    });
  }
  const health = result.data;
  const databaseLatencyMs = health.databaseLatencyMs ?? health.latencyMs ?? 0;
  const storageLatencyMs = health.storageLatencyMs ?? 0;
  return {
    database: {
      status: health.database === "ok" ? ("healthy" as const) : ("unavailable" as const),
      latencyMs: databaseLatencyMs,
    },
    storage: {
      status: health.storage === "ok" ? ("healthy" as const) : ("unavailable" as const),
      latencyMs: storageLatencyMs,
    },
  };
}

async function defaultDiagnosticsCheck(): Promise<PlatformDiagnostics> {
  const result = await apiServerRequestData(
    "/api/platform/health/metrics",
    platformDiagnosticsSchema,
  );
  if (!result.ok || !result.data) {
    throw Object.assign(new Error("Diagnostics unavailable"), {
      code: result.error ?? "CHECK_FAILED",
    });
  }
  return result.data;
}

export const getPlatformHealth = createPlatformHealthService({
  authorize: authorizePlatform,
  now: () => new Date(),
  checkApi: defaultApiCheck,
  checkAi: getAiHealth,
  checkDiagnostics: defaultDiagnosticsCheck,
  checkFirecrawl: checkFirecrawlHealth,
});

function overallFrom(subsystems: SubsystemHealth[]): "healthy" | "degraded" | "unhealthy" {
  if (subsystems.every((s) => s.status === "healthy")) return "healthy";
  if (subsystems.some((s) => s.status === "unhealthy")) return "unhealthy";
  return "degraded";
}

function componentSubsystem(
  name: string,
  component: ComponentHealth,
  healthyDetail: string,
): SubsystemHealth {
  return {
    name,
    status: component.status === "healthy" ? "healthy" : "unhealthy",
    detail:
      component.status === "healthy"
        ? healthyDetail
        : `Tidak tersedia${component.code ? ` (${component.code})` : ""}`,
  };
}

export function summarizePlatformHealth(health: PlatformHealth): PlatformHealthSummary {
  const subsystems: SubsystemHealth[] = [
    componentSubsystem(
      "Database",
      health.database,
      `Latensi ${String(health.database.latencyMs)} ms`,
    ),
    componentSubsystem(
      "Penyimpanan",
      health.storage,
      `Latensi ${String(health.storage.latencyMs)} ms`,
    ),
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
          ? `${String(health.mcp.counts["healthy"])} sehat`
          : health.mcp.status === "degraded"
            ? `${String(health.mcp.counts["unhealthy"])} tidak sehat`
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

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
