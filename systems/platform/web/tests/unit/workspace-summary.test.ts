import { describe, expect, it } from "vitest";
import { buildWorkspaceOverview } from "@/lib/workspace/overview";

const base = {
  institutionName: "PPID Bojonegoro",
  institutionSlug: "ppid-bojonegoro",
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
  it("uses onboarding mode and one next-best action when no active version exists", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: [{ status: "healthy" as const }],
      agents: [{
        id: "00000000-0000-4000-8000-000000000101",
        name: "Agent PPID",
        status: "draft" as const,
        activeVersionId: null,
        activeVersionNumber: null,
        identityComplete: true,
        activeSkillCount: 1,
        requiredScenariosReady: true,
      }],
    });
    expect(view.mode).toBe("onboarding");
    expect(view.nextAction).toEqual({
      label: "Publikasikan agent pertama",
      href: "/workspace/ppid-bojonegoro/versions?agentId=00000000-0000-4000-8000-000000000101",
    });
    expect(view.progress).toEqual({ completed: 4, total: 5 });
  });

  it("aggregates every agent instead of using the first agent as a proxy", () => {
    const view = buildWorkspaceOverview({
      ...base,
      agents: [
        { id: "a", name: "Agent awal", status: "draft" as const, activeVersionId: null, activeVersionNumber: null, identityComplete: false, activeSkillCount: 0, requiredScenariosReady: false },
        { id: "b", name: "Agent aktif", status: "published" as const, activeVersionId: "v2", activeVersionNumber: 2, identityComplete: true, activeSkillCount: 2, requiredScenariosReady: true },
        { id: "c", name: "Agent lain", status: "published" as const, activeVersionId: "v4", activeVersionNumber: 4, identityComplete: true, activeSkillCount: 1, requiredScenariosReady: true },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.agentCounts).toEqual({ draft: 1, published: 2 });
    expect(view.activeVersions).toEqual([
      { agentId: "b", agentName: "Agent aktif", versionNumber: 2 },
      { agentId: "c", agentName: "Agent lain", versionNumber: 4 },
    ]);
    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 1, failed: 1 });
    expect(view.connectionCounts).toEqual({ healthy: 1, degraded: 1, unknown: 1 });
  });

  it("never invents percentages and deep-links the earliest real blocker", () => {
    const view = buildWorkspaceOverview({ ...base, agents: [] });
    expect(view.progress).toEqual({ completed: 1, total: 5 });
    expect(view.nextAction).toEqual({ label: "Periksa Agent & Skill", href: "/workspace/ppid-bojonegoro/agent" });
    expect(view.blockers[0]?.label).toBe("Invariant agent workspace bermasalah");
    expect(JSON.stringify(view)).not.toContain("percent");
  });
});
