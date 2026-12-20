import { describe, expect, it, vi } from "vitest";
import {
  createPlatformHealthService,
  summarizePlatformHealth,
  type PlatformDiagnostics,
} from "@/lib/health/service";

const actor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
  displayName: null,
  globalRole: "platform_admin" as const,
  disabled: false,
  memberships: [],
};

const now = () => new Date("2026-07-19T10:10:00.000Z");

const healthyDiagnostics: PlatformDiagnostics = {
  checkedAt: "2026-07-19T10:10:00.000Z",
  knowledgeWorker: {
    available: true,
    lastJobAt: "2026-07-19T10:09:00.000Z",
    oldestPendingActivityAt: null,
    expiredProcessingCount: 0,
    latestFailedAt: null,
    counts: { completed: 2 },
  },
  mcp: { available: true, counts: { healthy: 2, unhealthy: 0, unknown: 0 } },
  scraping: {
    available: true,
    lastHeartbeatAt: "2026-07-19T10:09:30.000Z",
    candidateQueueDepth: 1,
    promotionQueueDepth: 2,
  },
};

const healthyFirecrawl = { status: "healthy" as const };

function service(overrides: Record<string, unknown> = {}) {
  return createPlatformHealthService({
    authorize: vi.fn(),
    now,
    checkApi: vi.fn().mockResolvedValue({
      database: { status: "healthy", latencyMs: 3 },
      storage: { status: "healthy", latencyMs: 4 },
    }),
    checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: ["gemma4:26b"] }),
    checkDiagnostics: vi.fn().mockResolvedValue(healthyDiagnostics),
    checkFirecrawl: vi.fn().mockResolvedValue(healthyFirecrawl),
    ...overrides,
  });
}

describe("platform health service", () => {
  it("authorizes first and reports database and storage separately", async () => {
    const authorize = vi.fn();
    const health = await service({ authorize })(actor);

    expect(authorize).toHaveBeenCalledWith(actor);
    expect(health.database).toEqual({ status: "healthy", latencyMs: 3 });
    expect(health.storage).toEqual({ status: "healthy", latencyMs: 4 });
    expect(health.knowledgeWorker.status).toBe("healthy");
    expect(health.mcp.status).toBe("healthy");
    const summary = summarizePlatformHealth(health);
    expect(summary.subsystems.find((item) => item.name === "Database")?.status).toBe("healthy");
    expect(summary.subsystems.find((item) => item.name === "Penyimpanan")?.status).toBe("healthy");
  });

  it("keeps database healthy when only storage is unavailable", async () => {
    const health = await service({
      checkApi: vi.fn().mockResolvedValue({
        database: { status: "healthy", latencyMs: 3 },
        storage: { status: "unavailable", latencyMs: 8 },
      }),
    })(actor);

    const summary = summarizePlatformHealth(health);
    expect(summary.subsystems.find((item) => item.name === "Database")?.status).toBe("healthy");
    expect(summary.subsystems.find((item) => item.name === "Penyimpanan")?.status).toBe(
      "unhealthy",
    );
  });

  it("marks both components unavailable when the API is unreachable", async () => {
    const health = await service({
      checkApi: vi.fn().mockRejectedValue(Object.assign(new Error("down"), { code: "API_DOWN" })),
      checkDiagnostics: vi.fn().mockRejectedValue(new Error("down")),
    })(actor);

    expect(health.database.status).toBe("unavailable");
    expect(health.storage.status).toBe("unavailable");
    expect(health.knowledgeWorker).toEqual({ status: "failing", lastJobAt: null, counts: {} });
    expect(health.mcp).toEqual({ status: "unknown", counts: {} });
  });

  it("does not leak private dependency metadata", async () => {
    const health = await service({
      checkApi: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("token private"), { code: "DB_DOWN" })),
      checkAi: vi.fn().mockRejectedValue(new Error("prompt private")),
      checkDiagnostics: vi.fn().mockRejectedValue(new Error("endpoint private")),
      checkFirecrawl: vi.fn().mockRejectedValue(new Error("credential private")),
    })(actor);

    expect(health.database).toMatchObject({ status: "unavailable", code: "DB_DOWN" });
    expect(JSON.stringify(health)).not.toMatch(
      /endpoint|credential|token|content|prompt|input|response/i,
    );
  });

  it("marks an old pending job stale despite recent unrelated activity", async () => {
    const health = await service({
      checkDiagnostics: vi.fn().mockResolvedValue({
        ...healthyDiagnostics,
        knowledgeWorker: {
          ...requiredValue(healthyDiagnostics.knowledgeWorker),
          counts: { pending: 1, completed: 1 },
          oldestPendingActivityAt: "2026-07-19T10:00:00.000Z",
        },
      }),
    })(actor);

    expect(health.knowledgeWorker.status).toBe("stale");
  });

  it("marks the worker failing for a recent failed job", async () => {
    const health = await service({
      checkDiagnostics: vi.fn().mockResolvedValue({
        ...healthyDiagnostics,
        knowledgeWorker: {
          ...requiredValue(healthyDiagnostics.knowledgeWorker),
          latestFailedAt: "2026-07-19T10:08:00.000Z",
          counts: { completed: 47, failed: 1 },
        },
      }),
    })(actor);

    expect(health.knowledgeWorker.status).toBe("failing");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
