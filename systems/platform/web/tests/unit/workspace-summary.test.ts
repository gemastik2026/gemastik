import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiServerRequest } = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
}));

vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import { buildWorkspaceOverview, getWorkspaceOverview } from "@/lib/workspace/overview";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const base = {
  institutionName: "PPID Bojonegoro",
  institutionSlug: "ppid-bojonegoro",
  agents: [],
  skills: [] as Array<{ publication_status: string; archived_at: string | null }>,
  knowledge: [
    { status: "ready" as const },
    { status: "processing" as const },
    { status: "failed" as const },
  ],
  connections: [
    { status: "healthy" as const },
    { status: "unhealthy" as const },
    { status: "unknown" as const },
  ],
  activity: [
    {
      id: 1,
      action: "agent.updated",
      objectType: "agent",
      result: "success",
      createdAt: "2026-07-22T03:00:00.000Z",
      metadata: { status: "draft" },
    },
  ],
};

describe("adaptive workspace overview", () => {
  it("uses onboarding mode and shows skill lifecycle counts instead of agent version status", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: [{ status: "healthy" as const }],
      agents: [
        {
          id: "00000000-0000-4000-8000-000000000101",
          name: "Agent PPID",
          identityComplete: true,
          activeSkillCount: 1,
        },
      ],
      skills: [
        { publication_status: "published", archived_at: null },
        { publication_status: "unpublished", archived_at: null },
        { publication_status: "unpublished", archived_at: "2026-07-22T03:00:00.000Z" },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.skillCounts).toEqual({ published: 1, unpublished: 1, archived: 1 });
  });

  it("does not require retired Agent identity fields for a ready global workspace", () => {
    const view = buildWorkspaceOverview({
      ...base,
      agents: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Agen Bojonegoro",
          identityComplete: false,
          activeSkillCount: 1,
        },
      ],
      skills: [{ publication_status: "published", archived_at: null }],
      knowledge: [{ status: "ready" as const }],
      connections: [{ status: "healthy" as const }],
    });

    expect(view.blockers).toEqual([]);
    expect(view.nextAction).toBeNull();
  });

  it("aggregates skill lifecycle states across all agents", () => {
    const view = buildWorkspaceOverview({
      ...base,
      skills: [
        { publication_status: "published", archived_at: null },
        { publication_status: "published", archived_at: null },
        { publication_status: "unpublished", archived_at: null },
        { publication_status: "unpublished", archived_at: "2026-07-22T03:00:00.000Z" },
      ],
      agents: [
        { id: "a", name: "Agent awal", identityComplete: false, activeSkillCount: 0 },
        { id: "b", name: "Agent aktif", identityComplete: true, activeSkillCount: 2 },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.skillCounts).toEqual({ published: 2, unpublished: 1, archived: 1 });
    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 1, failed: 1 });
    expect(view.connectionCounts).toEqual({ healthy: 1, degraded: 1, unknown: 1 });
  });

  it("counts empty knowledge and connection categories as zero", () => {
    const view = buildWorkspaceOverview({
      ...base,
      knowledge: [],
      connections: [],
    });

    expect(view.knowledgeCounts).toEqual({ ready: 0, processing: 0, failed: 0 });
    expect(view.connectionCounts).toEqual({ healthy: 0, degraded: 0, unknown: 0 });
  });

  it("counts populated knowledge and connection categories while keeping empty ones at zero", () => {
    const view = buildWorkspaceOverview({
      ...base,
      knowledge: [
        { status: "ready" as const },
        { status: "ready" as const },
        { status: "processing" as const },
      ],
      connections: [{ status: "healthy" as const }, { status: "unhealthy" as const }],
    });

    expect(view.knowledgeCounts).toEqual({ ready: 2, processing: 1, failed: 0 });
    expect(view.connectionCounts).toEqual({ healthy: 1, degraded: 1, unknown: 0 });
  });

  it("never invents percentages and deep-links the earliest real blocker", () => {
    const view = buildWorkspaceOverview({ ...base, agents: [] });
    expect(view.progress).toEqual({ completed: 1, total: 3 });
    expect(view.nextAction).toEqual({
      label: "Periksa Skills",
      href: "/workspace/ppid-bojonegoro/skills",
    });
    expect(view.blockers[0]).toEqual({
      label: "Invariant workspace belum siap",
      href: "/workspace/ppid-bojonegoro/skills",
    });
    expect(JSON.stringify(view)).not.toContain("sandbox");
    expect(JSON.stringify(view)).not.toContain("Skenario");
    expect(JSON.stringify(view)).not.toContain("percent");
  });
});

type OverviewApiResult = {
  ok: boolean;
  status: number;
  error: string | null;
  data: unknown;
};

function overviewApiResult(path: string): OverviewApiResult {
  if (path.endsWith("/agent")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: {
        agent: {
          id: GLOBAL_AGENT_ID,
          name: "PPID Agent",
          description: "Layanan PPID",
          instructions: "Jawab dari sumber resmi.",
          fallback_message: "Informasi belum dapat diverifikasi.",
        },
      },
    };
  }
  if (path.endsWith("/skills")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: {
        skills: [{ agentId: GLOBAL_AGENT_ID, publicationStatus: "published", archivedAt: null }],
      },
    };
  }
  if (path.endsWith("/knowledge")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: { sources: [{ status: "ready" }] },
    };
  }
  if (path.endsWith("/mcp/connections")) {
    return {
      ok: true,
      status: 200,
      error: null,
      data: { connections: [{ status: "healthy" }] },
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
            action: "agent.updated",
            object_type: "agent",
            result: "success",
            created_at: "2026-07-22T03:00:00.000Z",
            metadata: { status: "draft" },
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

  it("loads the institution workspace through the NestJS endpoints", async () => {
    apiServerRequest.mockImplementation(async (path: string) => overviewApiResult(path));

    const view = await getWorkspaceOverview({
      institutionId: "institution-ppid",
      institutionName: "PPID",
      institutionSlug: "ppid",
    });

    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 0, failed: 0 });
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/ppid/agent");
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/ppid/skills");
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/ppid/knowledge");
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/ppid/mcp/connections");
    expect(apiServerRequest).toHaveBeenCalledWith("/api/workspaces/ppid/audit?limit=8");
  });

  it("loads readiness from the singleton global Agent payload", async () => {
    apiServerRequest.mockImplementation(async (path: string) => overviewApiResult(path));

    await getWorkspaceOverview({
      institutionId: "institution-ppid",
      institutionName: "PPID",
      institutionSlug: "ppid",
    });

    const agentCall = apiServerRequest.mock.calls.find(
      ([path]) => path === "/api/workspaces/ppid/agent",
    );
    expect(agentCall).toBeTruthy();
  });

  it("normalizes summary activity without carrying audit metadata", async () => {
    apiServerRequest.mockImplementation(async (path: string) => overviewApiResult(path));

    const view = await getWorkspaceOverview({
      institutionId: "institution-ppid",
      institutionName: "PPID",
      institutionSlug: "ppid",
    });

    expect(view.activity[0]).toEqual({
      id: 1,
      action: "agent.updated",
      objectType: "agent",
      result: "success",
      createdAt: "2026-07-22T03:00:00.000Z",
    });
    expect(JSON.stringify(view.activity)).not.toContain("status");
  });
});
