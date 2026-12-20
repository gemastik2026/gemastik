import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiServerRequest } = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
}));

vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import { buildWorkspaceOverview, getWorkspaceOverview } from "@/lib/workspace/overview";

const base = {
  institutionName: "Dukcapil Bojonegoro",
  institutionSlug: "dukcapil",
  connections: { total: 3, healthy: 1, degraded: 1, unknown: 1 },
  knowledge: { total: 4, awaitingReview: 1, ready: 2, processing: 1, failed: 1 },
  activity: [
    {
      id: 1,
      action: "mcp.health_checked",
      objectType: "mcp_connection",
      result: "success",
      createdAt: "2026-07-22T03:00:00.000Z",
    },
  ],
};

describe("workspace overview view model", () => {
  it("surfaces the MCP connections that need action and the review queue", () => {
    const view = buildWorkspaceOverview(base);

    expect(view.connectionCounts).toEqual({ total: 3, healthy: 1, degraded: 1, unknown: 1 });
    expect(view.knowledgeCounts).toEqual({
      total: 4,
      awaitingReview: 1,
      ready: 2,
      processing: 1,
      failed: 1,
    });
  });

  it("links each actionable summary to the matching filtered collection", () => {
    const view = buildWorkspaceOverview(base);

    expect(view.links.unhealthyConnections).toBe("/workspace/dukcapil/mcp?health=unhealthy");
    expect(view.links.awaitingReview).toBe("/workspace/dukcapil/knowledge?status=awaiting_review");
    expect(view.links.addConnection).toBe("/workspace/dukcapil/mcp?add=1");
    expect(view.links.addSource).toBe("/workspace/dukcapil/knowledge?add=1");
  });

  it("keeps empty counts at zero without inventing onboarding progress", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: { total: 0, healthy: 0, degraded: 0, unknown: 0 },
      knowledge: { total: 0, awaitingReview: 0, ready: 0, processing: 0, failed: 0 },
    });

    expect(view.connectionCounts).toEqual({ total: 0, healthy: 0, degraded: 0, unknown: 0 });
    expect(view.knowledgeCounts).toEqual({
      total: 0,
      awaitingReview: 0,
      ready: 0,
      processing: 0,
      failed: 0,
    });
    expect(JSON.stringify(view)).not.toContain("percent");
  });

  it("normalizes negative or malformed counters to zero", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: { total: -1, healthy: Number.NaN, degraded: 2.9, unknown: 0 },
      knowledge: {
        total: 1,
        awaitingReview: -3,
        ready: 0,
        processing: 0,
        failed: 0,
      },
    });

    expect(view.connectionCounts).toEqual({ total: 0, healthy: 0, degraded: 2, unknown: 0 });
    expect(view.knowledgeCounts.awaitingReview).toBe(0);
  });
});

type OverviewApiResult = {
  ok: boolean;
  status: number;
  error: string | null;
  data: unknown;
};

function connectionTotal(path: string): number {
  const url = new URL(path, "http://localhost");
  const health = url.searchParams.get("health");
  if (health === "healthy") return 2;
  if (health === "unhealthy") return 1;
  if (health === "unknown") return 3;
  return 6;
}

function overviewApiResult(path: string): OverviewApiResult {
  if (path.includes("/mcp/collection")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: {
        items: [],
        page: 1,
        pageSize: 1,
        totalItems: connectionTotal(path),
        totalPages: 1,
      },
    };
  }
  if (path.includes("/knowledge/status-counts")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: {
        counts: {
          uploaded: 0,
          parsing: 1,
          awaiting_review: 2,
          rejected: 0,
          approved: 0,
          indexing: 0,
          ready: 5,
          parse_failed: 1,
          index_failed: 0,
          pending: 0,
          processing: 1,
          failed: 0,
          superseded: 0,
        },
      },
    };
  }
  if (path.includes("/audit")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: {
        events: [
          {
            id: 1,
            action: "knowledge.reviewed",
            object_type: "knowledge_source",
            result: "success",
            created_at: "2026-07-22T03:00:00.000Z",
            metadata: { status: "approved" },
          },
        ],
      },
    };
  }
  throw new Error(`unexpected path ${path}`);
}

describe("workspace overview data loading", () => {
  beforeEach(() => {
    apiServerRequest.mockReset();
  });

  it("loads pagination-safe totals and knowledge status counts from the workspace API", async () => {
    apiServerRequest.mockImplementation((path: string) => Promise.resolve(overviewApiResult(path)));

    const view = await getWorkspaceOverview({
      institutionId: "dukcapil-id",
      institutionName: "Dukcapil",
      institutionSlug: "dukcapil",
    });

    expect(view.connectionCounts).toEqual({ total: 6, healthy: 2, degraded: 1, unknown: 3 });
    expect(view.knowledgeCounts).toEqual({
      total: 10,
      awaitingReview: 2,
      ready: 5,
      processing: 2,
      failed: 1,
    });
    expect(apiServerRequest).toHaveBeenCalledWith(
      "/api/workspaces/dukcapil/mcp/collection?mode=numbered&page=1&pageSize=1",
    );
    expect(apiServerRequest).toHaveBeenCalledWith(
      "/api/workspaces/dukcapil/mcp/collection?mode=numbered&page=1&pageSize=1&health=unhealthy",
    );
    expect(apiServerRequest).toHaveBeenCalledWith(
      "/api/workspaces/dukcapil/knowledge/status-counts",
    );
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/dukcapil/audit?limit=8");
  });

  it("does not depend on Agent prerequisites or published Skill counts", async () => {
    apiServerRequest.mockImplementation((path: string) => Promise.resolve(overviewApiResult(path)));

    await getWorkspaceOverview({
      institutionName: "Dukcapil",
      institutionSlug: "dukcapil",
    });

    expect(apiServerRequest.mock.calls.some(([path]) => String(path).endsWith("/agent"))).toBe(
      false,
    );
    expect(apiServerRequest.mock.calls.some(([path]) => String(path).endsWith("/skills"))).toBe(
      false,
    );
  });

  it("normalizes activity without carrying audit metadata", async () => {
    apiServerRequest.mockImplementation((path: string) => Promise.resolve(overviewApiResult(path)));

    const view = await getWorkspaceOverview({
      institutionName: "Dukcapil",
      institutionSlug: "dukcapil",
    });

    expect(view.activity[0]).toEqual({
      id: 1,
      action: "knowledge.reviewed",
      objectType: "knowledge_source",
      result: "success",
      createdAt: "2026-07-22T03:00:00.000Z",
    });
    expect(JSON.stringify(view.activity)).not.toContain("metadata");
  });

  it("fails when a summary source cannot be loaded", async () => {
    apiServerRequest.mockImplementation((path: string) => {
      try {
        if (path.includes("/knowledge/status-counts")) {
          return Promise.resolve({ ok: false, status: 503, error: "API_UNAVAILABLE", data: null });
        }
        return Promise.resolve(overviewApiResult(path));
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    });

    await expect(
      getWorkspaceOverview({ institutionName: "Dukcapil", institutionSlug: "dukcapil" }),
    ).rejects.toThrow("Ringkasan Basis Pengetahuan tidak dapat dimuat.");
  });
});
