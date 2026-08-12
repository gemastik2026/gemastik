import { beforeEach, describe, expect, it, vi } from "vitest";

const { createAdminSupabaseMock } = vi.hoisted(() => ({
  createAdminSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: createAdminSupabaseMock,
}));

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

  it("does not require retired Agent identity fields for a ready global workspace", () => {
    const view = buildWorkspaceOverview({
      ...base,
      agents: [{
        id: "00000000-0000-4000-8000-000000000001",
        name: "Agen Bojonegoro",
        identityComplete: false,
        activeSkillCount: 1,
      }],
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

  it("never invents percentages and deep-links the earliest real blocker", () => {
    const view = buildWorkspaceOverview({ ...base, agents: [] });
    expect(view.progress).toEqual({ completed: 1, total: 3 });
    expect(view.nextAction).toEqual({ label: "Periksa Skills", href: "/workspace/ppid-bojonegoro/skills" });
    expect(view.blockers[0]).toEqual({ label: "Invariant workspace belum siap", href: "/workspace/ppid-bojonegoro/skills" });
    expect(JSON.stringify(view)).not.toContain("sandbox");
    expect(JSON.stringify(view)).not.toContain("Skenario");
    expect(JSON.stringify(view)).not.toContain("percent");
  });
});

type OverviewQueryCall = { table: string; column: string; value: unknown };
type OverviewQueryResult = {
  data: unknown;
  error: { code?: string; message: string } | null;
};
type OverviewQueryBuilder = {
  select: (columns: string) => OverviewQueryBuilder;
  eq: (column: string, value: unknown) => OverviewQueryBuilder;
  is: (column: string, value: unknown) => OverviewQueryBuilder;
  order: (...args: unknown[]) => OverviewQueryBuilder;
  limit: (count: number) => OverviewQueryBuilder;
  maybeSingle: () => Promise<OverviewQueryResult>;
  then: PromiseLike<OverviewQueryResult>["then"];
};

function overviewQueryBuilder(table: string, calls: OverviewQueryCall[]) {
  const filters: Array<{ column: string; value: unknown }> = [];
  const builder = {} as OverviewQueryBuilder;
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn((column: string, value: unknown) => {
    filters.push({ column, value });
    calls.push({ table, column, value });
    return builder;
  });
  builder.is = vi.fn((column: string, value: unknown) => {
    filters.push({ column, value });
    calls.push({ table, column, value });
    return builder;
  });
  builder.order = vi.fn(() => builder);
  builder.limit = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => ({
    data: table === "knowledge_spaces" ? { id: "space-ppid" } : null,
    error: null,
  }));
  builder.then = ((resolve: (value: OverviewQueryResult) => unknown, reject?: (reason: unknown) => unknown) => {
    const legacyGlobalFilter = filters.some(
      ({ column, value }) => column === "knowledge_space_id" && value === "global",
    );
    const result = table === "knowledge_sources"
      ? legacyGlobalFilter
        ? { data: null, error: { code: "22P02", message: "invalid input syntax for type uuid: 'global'" } }
        : { data: [{ status: "ready" }], error: null }
      : table === "audit_events"
        ? { data: [{ id: 1, action: "agent.updated", object_type: "agent", result: "success", created_at: "2026-07-22T03:00:00.000Z" }], error: null }
      : { data: [], error: null };
    return Promise.resolve(result).then(resolve, reject);
  }) as OverviewQueryBuilder["then"];
  return builder;
}

describe("workspace overview data loading", () => {
  beforeEach(() => {
    createAdminSupabaseMock.mockReset();
  });

  it("loads knowledge from the institution-owned Space instead of the legacy global sentinel", async () => {
    const calls: OverviewQueryCall[] = [];
    createAdminSupabaseMock.mockReturnValue({
      from: (table: string) => overviewQueryBuilder(table, calls),
    });

    const view = await getWorkspaceOverview({
      institutionId: "institution-ppid",
      institutionName: "PPID",
      institutionSlug: "ppid",
    });

    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 0, failed: 0 });
    expect(calls).toContainEqual({ table: "knowledge_spaces", column: "owner_scope", value: "institution" });
    expect(calls).toContainEqual({ table: "knowledge_spaces", column: "institution_id", value: "institution-ppid" });
    expect(calls).toContainEqual({ table: "knowledge_sources", column: "knowledge_space_id", value: "space-ppid" });
    expect(calls).not.toContainEqual({ table: "knowledge_sources", column: "knowledge_space_id", value: "global" });
    expect(calls.some(({ table }) => table === "agent_test_scenarios" || table === "sandbox_runs")).toBe(false);
  });

  it("loads readiness from the singleton global Agent", async () => {
    const calls: OverviewQueryCall[] = [];
    createAdminSupabaseMock.mockReturnValue({
      from: (table: string) => overviewQueryBuilder(table, calls),
    });

    await getWorkspaceOverview({
      institutionId: "institution-ppid",
      institutionName: "PPID",
      institutionSlug: "ppid",
    });

    expect(calls).toContainEqual({ table: "agents", column: "id", value: GLOBAL_AGENT_ID });
    expect(calls).toContainEqual({ table: "agents", column: "institution_id", value: null });
  });

  it("normalizes summary activity without carrying audit metadata", async () => {
    const calls: OverviewQueryCall[] = [];
    createAdminSupabaseMock.mockReturnValue({
      from: (table: string) => overviewQueryBuilder(table, calls),
    });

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
    expect(calls).toContainEqual({ table: "audit_events", column: "institution_id", value: "institution-ppid" });
  });
});
