import type { AiHealth } from "@/lib/ai/types";

export type ScrapingHealth = {
  firecrawl: { status: "healthy" | "unhealthy"; latencyMs?: number | undefined };
  scrapingWorker: { status: "healthy" | "stale" | "unknown"; lastHeartbeatAt: string | null };
  candidateQueue: { status: "healthy" | "backlogged" | "unknown"; depth: number };
  promotionQueue: { status: "healthy" | "backlogged" | "unknown"; depth: number };
};

export type ComponentHealth = {
  status: "healthy" | "unavailable";
  latencyMs: number;
  code?: string | undefined;
};

export type PlatformHealth = {
  checkedAt: string;
  database: ComponentHealth;
  storage: ComponentHealth;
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
  scraping: ScrapingHealth;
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
