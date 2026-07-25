import "server-only";

import type { ScrapingHealth } from "@/lib/health/types";

const FIRECRAWL_HEALTH_TIMEOUT_MS = 5_000;

type FirecrawlHealthOptions = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
};

export async function checkFirecrawlHealth({
  baseUrl = process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl-api:3002",
  fetchImpl = fetch,
}: FirecrawlHealthOptions = {}): Promise<ScrapingHealth["firecrawl"]> {
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/`, {
      signal: AbortSignal.timeout(FIRECRAWL_HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return { status: "unhealthy" };
    return { status: "healthy", latencyMs: Date.now() - startedAt };
  } catch {
    return { status: "unhealthy" };
  }
}
