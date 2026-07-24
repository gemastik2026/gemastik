import { beforeEach, describe, expect, it, vi } from "vitest";

const ids = {
  actor: "00000000-0000-4000-8000-000000000601",
  institution: "00000000-0000-4000-8000-000000000602",
  agent: "00000000-0000-4000-8000-000000000603",
  version: "00000000-0000-4000-8000-000000000604",
  skill: "00000000-0000-4000-8000-000000000605",
  draftSource: "00000000-0000-4000-8000-000000000606",
  snapshotSource: "00000000-0000-4000-8000-000000000607",
  draftScenario: "00000000-0000-4000-8000-000000000608",
  snapshotScenario: "00000000-0000-4000-8000-000000000609",
  run: "00000000-0000-4000-8000-000000000610",
};

const draft = (sourceId: string, scenarioId = ids.draftScenario) => ({
  id: ids.agent,
  institutionId: ids.institution,
  name: "PPID",
  description: "Test",
  instructions: "Grounded",
  fallbackMessage: "Fallback",
  lockVersion: 2,
  skills: [{ id: ids.skill, name: "Skill", description: "", instructions: "", active: true, sortOrder: 1, fields: [], knowledge: [{ sourceId, required: true }], tools: [] }],
  agentKnowledge: [],
  scenarios: [{
    id: scenarioId,
    name: `Scenario ${scenarioId}`,
    input: "Scenario input",
    required: true,
    sortOrder: 1,
    assertions: { citationRequired: true, expectedSkillId: ids.skill, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" as const },
  }],
});

const mocks = vi.hoisted(() => ({
  getAgentEditorData: vi.fn(),
  from: vi.fn(),
  insertedRuns: [] as Array<Record<string, unknown>>,
  insertedAudits: [] as Array<Record<string, unknown>>,
}));

function query(result: unknown) {
  const builder = {
    select: vi.fn(), eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn(),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue(result);
  return builder;
}

vi.mock("@/lib/agents/service", () => ({ getAgentEditorData: mocks.getAgentEditorData }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({ from: mocks.from }) }));

import { productionSandboxPorts } from "@/lib/sandbox/production";

describe("production sandbox target loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertedRuns.length = 0;
    mocks.insertedAudits.length = 0;
    mocks.getAgentEditorData.mockResolvedValue({ draft: draft(ids.draftSource) });
    mocks.from.mockImplementation((table: string) => {
      if (table === "institution_members") return query({ data: { user_id: ids.actor, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null });
      if (table === "agents") return query({ data: { id: ids.agent, institution_id: ids.institution, name: "PPID", description: "Test", instructions: "Grounded", fallback_message: "Fallback", active_version_id: ids.version }, error: null });
      if (table === "agent_versions") return query({ data: { id: ids.version, agent_id: ids.agent, institution_id: ids.institution, snapshot: { ...draft(ids.snapshotSource, ids.snapshotScenario), institutionId: undefined, lockVersion: undefined, schemaVersion: 1, model: "gemma4:31b", embeddingModel: "nomic-embed-text" } }, error: null });
      if (table === "lightrag_document_mappings") return query({ data: [], error: null });
      if (table === "mcp_tools") return query({ data: [], error: null });
      if (table === "sandbox_runs") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedRuns.push(payload); return { error: null }; }) };
      if (table === "audit_events") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedAudits.push(payload); return { error: null }; }) };
      throw new Error(`Unexpected table ${table}`);
    });
  });

  it("keeps draft and active-version knowledge allowlists divergent at the production boundary", async () => {
    const draftTarget = await productionSandboxPorts.loadTarget({ actorId: ids.actor, institutionId: ids.institution, agentId: ids.agent, target: "draft", input: "test" });
    const activeTarget = await productionSandboxPorts.loadTarget({ actorId: ids.actor, institutionId: ids.institution, agentId: ids.agent, target: "active_version", versionId: ids.version, scenarioId: ids.snapshotScenario, input: "test" });
    expect(draftTarget.agent.skills[0]).toMatchObject({ knowledgeSourceIds: [ids.draftSource] });
    expect(activeTarget.agent.skills[0]).toMatchObject({ knowledgeSourceIds: [ids.snapshotSource] });
    expect(activeTarget.scenario).toMatchObject({ id: ids.snapshotScenario, assertions: { expectedSkillId: ids.skill } });
  });

  it("persists snapshot scenario identity as immutable evidence without a live scenario FK", async () => {
    const result = {
      runId: ids.run,
      actorId: ids.actor,
      institutionId: ids.institution,
      agentId: ids.agent,
      scenarioId: ids.snapshotScenario,
      target: "active_version" as const,
      versionId: ids.version,
      input: "Snapshot scenario input",
      selectedSkillId: ids.skill,
      pendingMutation: null,
      status: "completed" as const,
      response: "Snapshot answer",
      citations: [],
      retrievalTrace: [],
      toolTrace: [],
      latencyMs: 1,
      error: null,
      assertions: { passed: true, checks: [] },
    };
    await productionSandboxPorts.saveRun(result);
    expect(mocks.insertedRuns.at(-1)).toMatchObject({
      scenario_id: null,
      target: "active_version",
      assertions: expect.objectContaining({ selectedScenarioId: ids.snapshotScenario }),
    });
  });

  it("keeps the live scenario FK for draft-target runs", async () => {
    const result = {
      runId: ids.run,
      actorId: ids.actor,
      institutionId: ids.institution,
      agentId: ids.agent,
      scenarioId: ids.draftScenario,
      target: "draft" as const,
      versionId: null,
      input: "Draft scenario input",
      selectedSkillId: ids.skill,
      pendingMutation: null,
      status: "completed" as const,
      response: "Draft answer",
      citations: [],
      retrievalTrace: [],
      toolTrace: [],
      latencyMs: 1,
      error: null,
      assertions: { passed: true, checks: [] },
    };
    await productionSandboxPorts.saveRun(result);
    expect(mocks.insertedRuns.at(-1)).toMatchObject({ scenario_id: ids.draftScenario, target: "draft" });
  });

  it("persists the Gemma identity in sandbox audit metadata", async () => {
    await productionSandboxPorts.appendAudit({
      actorId: ids.actor,
      institutionId: ids.institution,
      runId: ids.run,
      target: "draft",
      status: "completed",
      latencyMs: 12,
      model: "gemma4:31b",
    });

    expect(mocks.insertedAudits.at(-1)).toMatchObject({
      action: "sandbox.run",
      metadata: {
        target: "draft",
        status: "completed",
        latencyMs: 12,
        model: "gemma4:31b",
      },
    });
  });
});
