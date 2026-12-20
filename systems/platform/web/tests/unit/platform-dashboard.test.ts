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
      loadActivity: () => Promise.resolve([]),
      count: (table, filters = {}) => {
        try {
          const suffix =
            filters["status"] === "active"
              ? ":active"
              : filters["status"] === "healthy"
                ? ":healthy"
                : filters["status"] === "unknown"
                  ? ":unknown"
                  : filters["publication_status"] === "published"
                    ? ":published"
                    : filters["serving_state"] === "serving"
                      ? ":serving"
                      : "";
          return Promise.resolve(counts[`${table}${suffix}`] ?? null);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      },
    });

    await expect(dashboard(actor)).resolves.toEqual({
      institutions: { total: 5, active: 3, inactive: 2 },
      skills: { total: 8, published: 6 },
      knowledge: { total: 11, serving: 9 },
      mcp: { total: 4, healthy: 3, attention: 1 },
      activity: { status: "loaded", items: [] },
      generatedAt: "2026-08-12T10:00:00.000Z",
    });
  });

  it("returns latest cross-owner activity with Platform and institution owner labels", async () => {
    const dashboard = createPlatformDashboardService({
      authorize: vi.fn(),
      count: () => Promise.resolve(0),
      now: () => new Date("2026-08-12T10:00:00.000Z"),
      loadActivity: () =>
        Promise.resolve([
          {
            id: 2,
            action: "platform.updated",
            objectType: "platform",
            result: "success",
            createdAt: "2026-08-12T09:00:00.000Z",
            ownerLabel: "Platform",
          },
          {
            id: 1,
            action: "knowledge.published",
            objectType: "knowledge_source",
            result: "success",
            createdAt: "2026-08-12T08:00:00.000Z",
            ownerLabel: "PPID A",
          },
        ]),
    });

    await expect(dashboard(actor)).resolves.toMatchObject({
      activity: {
        status: "loaded",
        items: [{ ownerLabel: "Platform" }, { ownerLabel: "PPID A" }],
      },
    });
  });

  it("keeps metrics available when the Platform activity query is unavailable", async () => {
    const dashboard = createPlatformDashboardService({
      authorize: vi.fn(),
      count: () => Promise.resolve(1),
      now: () => new Date(),
      loadActivity: () => Promise.resolve(null),
    });

    await expect(dashboard(actor)).resolves.toMatchObject({
      institutions: { total: 1 },
      activity: { status: "unavailable" },
    });
  });

  it("fails closed through the injected authorization boundary", async () => {
    const authorize = vi.fn(() => {
      throw new Error("forbidden");
    });
    const count = vi.fn();
    const dashboard = createPlatformDashboardService({
      authorize,
      now: () => new Date(),
      count,
      loadActivity: vi.fn(),
    });
    await expect(dashboard(actor)).rejects.toThrow("forbidden");
    expect(count).not.toHaveBeenCalled();
  });
});
