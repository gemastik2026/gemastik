import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import { createPlatformDashboardService } from "@/lib/platform/dashboard";

const actor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

describe("Platform dashboard service", () => {
  it("aggregates owner-agnostic management counts and derives attention metrics", async () => {
    const counts: Record<string, number> = {
      institutions: 5,
      "institutions:active": 3,
      skills: 8,
      "skills:published": 6,
      knowledge_sources: 11,
      "knowledge_sources:serving": 9,
      mcp_connections: 4,
      "mcp_connections:healthy": 3,
      "mcp_connections:unknown": 1,
    };
    const dashboard = createPlatformDashboardService({
      authorize: vi.fn(),
      now: () => new Date("2026-08-12T10:00:00.000Z"),
      count: async (table, filters = {}) => {
        const suffix = filters.status === "active"
          ? ":active"
          : filters.status === "healthy"
            ? ":healthy"
            : filters.status === "unknown"
              ? ":unknown"
              : filters.publication_status === "published"
                ? ":published"
                : filters.serving_state === "serving"
                  ? ":serving"
                  : "";
        return counts[`${table}${suffix}`] ?? null;
      },
    });

    await expect(dashboard(actor)).resolves.toEqual({
      institutions: { total: 5, active: 3, inactive: 2 },
      skills: { total: 8, published: 6 },
      knowledge: { total: 11, serving: 9 },
      mcp: { total: 4, healthy: 3, attention: 1 },
      generatedAt: "2026-08-12T10:00:00.000Z",
    });
  });

  it("fails closed through the injected authorization boundary", async () => {
    const authorize = vi.fn(() => { throw new Error("forbidden"); });
    const count = vi.fn();
    const dashboard = createPlatformDashboardService({
      authorize,
      now: () => new Date(),
      count,
    });
    await expect(dashboard(actor)).rejects.toThrow("forbidden");
    expect(count).not.toHaveBeenCalled();
  });
});
