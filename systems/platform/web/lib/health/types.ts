import type { AiHealth } from "@/lib/ai/types";

export type PlatformHealth = {
  checkedAt: string;
  supabase: { status: "healthy" | "unavailable"; latencyMs: number; code?: string };
  ai: AiHealth;
  knowledgeWorker: {
    status: "healthy" | "stale" | "failing";
    lastJobAt: string | null;
    counts: Record<string, number>;
  };
  mcp: {
    status: "healthy" | "degraded" | "unknown";
    counts: Record<string, number>;
  };
};

export type SubsystemHealth = {
  name: string;
  status: "healthy" | "degraded" | "unhealthy";
  detail: string;
};

export type PlatformHealthSummary = {
  checkedAt: string;
  overall: "healthy" | "degraded" | "unhealthy";
  subsystems: SubsystemHealth[];
};
