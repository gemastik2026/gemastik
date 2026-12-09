import { describe, expect, it, vi } from "vitest";
import { createPlatformHealthService } from "@/lib/health/service";

const actor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
  displayName: null,
  globalRole: "platform_admin" as const,
  disabled: false,
  memberships: [],
};

describe("platform health service", () => {
  it("authorizes before checking and projects metadata-only health", async () => {
    const authorize = vi.fn();
    const service = createPlatformHealthService({
      authorize,
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 12, endpoint: "secret" }),
      checkAi: vi
        .fn()
        .mockResolvedValue({ status: "healthy", models: ["gemma4:26b"], prompt: "private" }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:00:00.000Z",
        counts: { pending: 2, failed: 1 },
        content: "private",
      }),
      checkMcp: vi.fn().mockResolvedValue({
        counts: { healthy: 3, unhealthy: 1, unknown: 0 },
        credential: "private",
      }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    const health = await service(actor);

    expect(authorize).toHaveBeenCalledWith(actor);
    expect(health).toMatchObject({
      checkedAt: "2026-07-19T10:10:00.000Z",
      supabase: { status: "healthy", latencyMs: 12 },
      knowledgeWorker: { status: "stale", counts: { pending: 2, failed: 1 } },
      mcp: { status: "degraded", counts: { healthy: 3, unhealthy: 1, unknown: 0 } },
    });
    expect(JSON.stringify(health)).not.toMatch(
      /endpoint|credential|token|content|prompt|input|response/i,
    );
  });

  it("isolates failed checks and exposes only a safe error code", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("token private"), { code: "DB_DOWN" })),
      checkAi: vi.fn().mockRejectedValue(new Error("prompt private")),
      checkKnowledge: vi.fn().mockRejectedValue(new Error("content private")),
      checkMcp: vi.fn().mockRejectedValue(new Error("endpoint private")),
      checkScraping: vi.fn().mockRejectedValue(new Error("scraping private")),
    });

    const health = await service(actor);
    expect(health.supabase).toEqual({
      status: "unavailable",
      latencyMs: expect.any(Number),
      code: "DB_DOWN",
    });
    expect(health.knowledgeWorker).toEqual({ status: "failing", lastJobAt: null, counts: {} });
    expect(health.mcp).toEqual({ status: "unknown", counts: {} });
    expect(JSON.stringify(health)).not.toMatch(
      /endpoint|credential|token|content|prompt|input|response/i,
    );
  });

  it("projects unavailable SSH tunnel AI health without private metadata", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({
        status: "tunnel_unavailable",
        message: "endpoint credential token private",
      }),
      checkKnowledge: vi.fn().mockResolvedValue({ lastJobAt: null, counts: {} }),
      checkMcp: vi.fn().mockResolvedValue({ counts: {} }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    const serialized = JSON.stringify(await service(actor));
    expect(serialized).toContain("Tunnel SSH AI");
    expect(serialized).not.toMatch(/endpoint|credential|token|content|prompt|input|response/i);
  });

  it("reports an old pending job stale despite unrelated recent completed activity", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: [] }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:09:59.000Z",
        oldestPendingActivityAt: "2026-07-19T10:00:00.000Z",
        counts: { pending: 1, completed: 1 },
      }),
      checkMcp: vi.fn().mockResolvedValue({ counts: { healthy: 1, unhealthy: 0, unknown: 0 } }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: new Date().toISOString() },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    expect((await service(actor)).knowledgeWorker.status).toBe("stale");
  });

  it("does not mark the worker unhealthy for historical failures", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: [] }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:09:00.000Z",
        latestFailedAt: "2026-07-18T10:09:00.000Z",
        counts: { completed: 47, failed: 20 },
      }),
      checkMcp: vi.fn().mockResolvedValue({ counts: { healthy: 1 } }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    expect((await service(actor)).knowledgeWorker.status).toBe("healthy");
  });

  it("marks the worker failing for a recent failed job", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: [] }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:09:00.000Z",
        latestFailedAt: "2026-07-19T10:08:00.000Z",
        counts: { completed: 47, failed: 1 },
      }),
      checkMcp: vi.fn().mockResolvedValue({ counts: { healthy: 1 } }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    expect((await service(actor)).knowledgeWorker.status).toBe("failing");
  });

  it("marks the worker stale when a processing lease has expired", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: [] }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:00:00.000Z",
        expiredProcessingCount: 1,
        counts: { processing: 1 },
      }),
      checkMcp: vi.fn().mockResolvedValue({ counts: { healthy: 1 } }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "healthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    expect((await service(actor)).knowledgeWorker.status).toBe("stale");
  });

  it("reports degraded (not unhealthy) when only Firecrawl is unavailable", async () => {
    const service = createPlatformHealthService({
      authorize: vi.fn(),
      now: () => new Date("2026-07-19T10:10:00.000Z"),
      checkSupabase: vi.fn().mockResolvedValue({ latencyMs: 1 }),
      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: [] }),
      checkKnowledge: vi.fn().mockResolvedValue({
        lastJobAt: "2026-07-19T10:09:00.000Z",
        counts: { completed: 1 },
      }),
      checkMcp: vi.fn().mockResolvedValue({ counts: { healthy: 1 } }),
      checkScraping: vi.fn().mockResolvedValue({
        firecrawl: { status: "unhealthy" },
        scrapingWorker: { status: "healthy", lastHeartbeatAt: "2026-07-19T10:09:00.000Z" },
        candidateQueue: { status: "healthy", depth: 0 },
        promotionQueue: { status: "healthy", depth: 0 },
      }),
    });

    const health = await service(actor);
    const { summarizePlatformHealth } = await import("@/lib/health/service");
    const summary = summarizePlatformHealth(health);

    expect(summary.overall).toBe("degraded");
    expect(summary.subsystems.find((s) => s.name === "Firecrawl")?.status).toBe("degraded");
    expect(summary.subsystems.find((s) => s.name === "Supabase")?.status).toBe("healthy");
  });
});
