import { describe, expect, it, vi } from "vitest";
import type { DataSource } from "typeorm";
import { PlatformHealthController } from "../../src/health/platform-health.controller";
import type { UserActor } from "../../src/common/actor";

const platformAdmin: UserActor = {
  kind: "user",
  userId: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
  displayName: null,
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
  sessionId: "00000000-0000-4000-8000-000000000002",
};

const institutionAdmin: UserActor = {
  ...platformAdmin,
  globalRole: null,
  memberships: [
    {
      institutionId: "00000000-0000-4000-8000-000000000003",
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

function controller() {
  const query = vi.fn((sql: string) => {
    try {
      if (sql.includes("from public.knowledge_jobs")) {
        return Promise.resolve([
          {
            status: "completed",
            created_at: new Date("2026-07-19T09:00:00.000Z"),
            available_at: null,
            started_at: new Date("2026-07-19T09:01:00.000Z"),
            completed_at: new Date("2026-07-19T09:02:00.000Z"),
            lease_expires_at: null,
          },
        ]);
      }
      if (sql.includes("from public.mcp_connections")) {
        return Promise.resolve([{ status: "healthy", count: 2 }]);
      }
      if (sql.includes("from public.web_scrape_workers")) {
        return Promise.resolve([{ last_heartbeat_at: new Date("2026-07-19T09:03:00.000Z") }]);
      }
      if (sql.includes("from public.web_scrape_jobs")) {
        return Promise.resolve([
          { status: "queued", count: 1 },
          { status: "needs_review", count: 3 },
        ]);
      }
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  });
  return new PlatformHealthController({ query } as unknown as DataSource);
}

describe("platform health metrics", () => {
  it("returns aggregate worker, MCP and scraping metrics to a platform admin", async () => {
    const metrics = await controller().metrics(platformAdmin);

    expect(metrics.knowledgeWorker).toMatchObject({
      available: true,
      lastJobAt: "2026-07-19T09:02:00.000Z",
      counts: { completed: 1 },
    });
    expect(metrics.mcp).toEqual({
      available: true,
      counts: { healthy: 2, unhealthy: 0, unknown: 0 },
    });
    expect(metrics.scraping).toMatchObject({
      available: true,
      lastHeartbeatAt: "2026-07-19T09:03:00.000Z",
      candidateQueueDepth: 1,
      promotionQueueDepth: 3,
    });
  });

  it("rejects an institution admin", async () => {
    await expect(controller().metrics(institutionAdmin)).rejects.toMatchObject({
      status: 403,
      code: "PLATFORM_ADMIN_REQUIRED",
    });
  });

  it("rejects an unauthenticated actor", async () => {
    await expect(controller().metrics(undefined)).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
  });
});
