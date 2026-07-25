import { describe, expect, it } from "vitest";
import { buildWorkspaceOverview } from "@/lib/workspace/overview";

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
  activity: [{ id: 1, action: "agent.updated", objectType: "agent", result: "success", createdAt: "2026-07-22T03:00:00.000Z", metadata: { status: "draft" } }],
};

describe("adaptive workspace overview", () => {
  it("uses onboarding mode and shows skill lifecycle counts instead of agent version status", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: [{ status: "healthy" as const }],
      agents: [{
        id: "00000000-0000-4000-8000-000000000101",
        name: "Agent PPID",
        identityComplete: true,
        activeSkillCount: 1,
        requiredScenariosReady: true,
      }],
      skills: [
        { publication_status: "published", archived_at: null },
        { publication_status: "unpublished", archived_at: null },
        { publication_status: "unpublished", archived_at: "2026-07-22T03:00:00.000Z" },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.skillCounts).toEqual({ published: 1, unpublished: 1, archived: 1 });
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
        { id: "a", name: "Agent awal", identityComplete: false, activeSkillCount: 0, requiredScenariosReady: false },
        { id: "b", name: "Agent aktif", identityComplete: true, activeSkillCount: 2, requiredScenariosReady: true },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.skillCounts).toEqual({ published: 2, unpublished: 1, archived: 1 });
    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 1, failed: 1 });
    expect(view.connectionCounts).toEqual({ healthy: 1, degraded: 1, unknown: 1 });
  });

  it("never invents percentages and deep-links the earliest real blocker", () => {
    const view = buildWorkspaceOverview({ ...base, agents: [] });
    expect(view.progress).toEqual({ completed: 1, total: 4 });
    expect(view.nextAction).toEqual({ label: "Periksa Agent & Skill", href: "/workspace/ppid-bojonegoro/agent" });
    expect(view.blockers[0]?.label).toBe("Invariant agent workspace bermasalah");
    expect(JSON.stringify(view)).not.toContain("percent");
  });
});
