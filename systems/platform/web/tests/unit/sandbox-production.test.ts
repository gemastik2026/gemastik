import { beforeEach, describe, expect, it, vi } from "vitest";

const ids = {
  actor: "00000000-0000-4000-8000-000000000601",
  institution: "00000000-0000-4000-8000-000000000602",
  agent: "00000000-0000-4000-8000-000000000603",
  skill: "00000000-0000-4000-8000-000000000605",
  draftSource: "00000000-0000-4000-8000-000000000606",
  draftScenario: "00000000-0000-4000-8000-000000000608",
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
  skills: [{ id: ids.skill, name: "Skill", description: "", instructions: "", active: true, sortOrder: 1, fields: [], knowledge: [{ sourceId, required: true }], tools: [], packageRevisionId: "00000000-0000-4000-8000-000000000611" }],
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
  callWorkspaceTool: vi.fn(),
  generate: vi.fn(),
}));

function query(result: unknown) {
  const builder = {
    select: vi.fn(), eq: vi.fn(), in: vi.fn(), not: vi.fn(), maybeSingle: vi.fn(),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.not.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue(result);
  return builder;
}

vi.mock("@/lib/agents/service", () => ({ getAgentEditorData: mocks.getAgentEditorData }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({ from: mocks.from }) }));
vi.mock("@/lib/mcp/service", () => ({ callWorkspaceTool: mocks.callWorkspaceTool }));
vi.mock("@/lib/ai/gateway", () => ({ aiGateway: { generate: mocks.generate } }));

import { productionSandboxPorts } from "@/lib/sandbox/production";

describe("production sandbox target loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertedRuns.length = 0;
    mocks.insertedAudits.length = 0;
    mocks.getAgentEditorData.mockResolvedValue({ draft: draft(ids.draftSource) });
    mocks.from.mockImplementation((table: string) => {
      if (table === "institution_members") return query({ data: { user_id: ids.actor, status: "active", role: "institution_admin", institutions: { status: "active" }, profiles: { disabled_at: null } }, error: null });
      if (table === "agents") return query({ data: { id: ids.agent, institution_id: ids.institution, name: "PPID", description: "Test", instructions: "Grounded", fallback_message: "Fallback", active_version_id: null }, error: null });
      if (table === "knowledge_sources") return query({ data: [], error: null });
      if (table === "mcp_tools") return query({ data: [], error: null });
      if (table === "sandbox_runs") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedRuns.push(payload); return { error: null }; }) };
      if (table === "audit_events") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedAudits.push(payload); return { error: null }; }) };
      throw new Error(`Unexpected table ${table}`);
    });
  });

  it("loads a live target with the draft's knowledge source IDs", async () => {
    const liveTarget = await productionSandboxPorts.loadTarget({ actorId: ids.actor, institutionId: ids.institution, agentId: ids.agent, target: "live", input: "test" });
    expect(liveTarget.target).toBe("live");
    expect(liveTarget.agent.skills[0]).toMatchObject({ knowledgeSourceIds: [ids.draftSource] });
    expect(liveTarget.scenario).toBeNull();
  });

  it("persists scenario identity for live-target runs", async () => {
    const result = {
      runId: ids.run,
      actorId: ids.actor,
      institutionId: ids.institution,
      agentId: ids.agent,
      scenarioId: ids.draftScenario,
      target: "live" as const,
      input: "Scenario input",
      selectedSkillId: ids.skill,
      pendingMutation: null,
      status: "completed" as const,
      response: "Live answer",
      citations: [],
      retrievalTrace: [],
      toolTrace: [],
      latencyMs: 1,
      error: null,
      assertions: { passed: true, checks: [] },
    };
    await productionSandboxPorts.saveRun(result);
    expect(mocks.insertedRuns.at(-1)).toMatchObject({
      scenario_id: ids.draftScenario,
      target: "active_version",
    });
  });

  it("uses Ollama generation for schema-constrained sandbox prompts", async () => {
    mocks.generate.mockResolvedValue({ text: '{"skillId":null}' });

    await expect(productionSandboxPorts.generate({
      prompt: "Classify this request",
      system: "Return JSON only",
      format: { type: "object" },
    })).resolves.toBe('{"skillId":null}');

    expect(mocks.generate).toHaveBeenCalledWith({
      prompt: "Classify this request",
      system: "Return JSON only",
      format: { type: "object" },
    });
  });

  it("persists the Gemma identity in sandbox audit metadata", async () => {
    await productionSandboxPorts.appendAudit({
      actorId: ids.actor,
      institutionId: ids.institution,
      runId: ids.run,
      target: "live",
      status: "completed",
      latencyMs: 12,
      model: "qwen3:14b",
    });

    expect(mocks.insertedAudits.at(-1)).toMatchObject({
      action: "sandbox.run",
      metadata: {
        target: "live",
        status: "completed",
        latencyMs: 12,
        model: "qwen3:14b",
      },
    });
  });
});
