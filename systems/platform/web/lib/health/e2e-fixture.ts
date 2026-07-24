import type { PlatformHealth } from "./types";

export function getE2ePlatformHealthFixture(): PlatformHealth {
  return {
    checkedAt: new Date().toISOString(),
    supabase: { status: "healthy", latencyMs: 12 },
    ai: { status: "healthy", models: ["llama3.1:8b"], dependencies: { ollama: "healthy" } },
    knowledgeWorker: {
      status: "healthy",
      lastJobAt: new Date().toISOString(),
      counts: { completed: 5, pending: 0, failed: 0 },
    },
    mcp: {
      status: "healthy",
      counts: { healthy: 2, unhealthy: 0, unknown: 0 },
    },
    scraping: {
      firecrawl: { status: "healthy", latencyMs: 45 },
      scrapingWorker: { status: "healthy", lastHeartbeatAt: new Date().toISOString() },
      candidateQueue: { status: "healthy", depth: 0 },
      promotionQueue: { status: "healthy", depth: 0 },
    },
  };
}
