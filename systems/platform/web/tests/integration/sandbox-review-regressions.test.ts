import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID();
const email = `sandbox-review-${suffix}@example.invalid`;
const password = "Only-for-confirmed-development-42!";
const ids = {
  oldScenario: crypto.randomUUID(),
  newScenario: crypto.randomUUID(),
  run: crypto.randomUUID(),
  skill: crypto.randomUUID(),
  newSkill: crypto.randomUUID(),
  sourceA: crypto.randomUUID(),
  sourceB: crypto.randomUUID(),
};

suite("hosted sandbox review migration regressions", () => {
  const admin = integrationEnabled ? adminClient() : null;
  let userId = "";
  let institutionId = "";
  let agentId = "";

  beforeAll(async () => {
    const { data: user, error: userError } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
    if (userError) throw userError;
    userId = user.user.id;
    const { error: profileError } = await admin!.from("profiles").upsert({ id: userId, email });
    if (profileError) throw profileError;
    const { data: institution, error: institutionError } = await admin!.from("institutions")
      .insert({ name: `Sandbox review ${suffix}`, slug: `sandbox-review-${suffix}`, created_by: userId })
      .select("id").single();
    if (institutionError) throw institutionError;
    institutionId = institution.id;
    const { error: membershipError } = await admin!.from("institution_members")
      .insert({ institution_id: institutionId, user_id: userId, role: "institution_admin", status: "active" });
    if (membershipError) throw membershipError;
    const { data: agent, error: agentError } = await admin!.from("agents")
      .insert({ institution_id: institutionId, name: "Review agent", created_by: userId, updated_by: userId })
      .select("id").single();
    if (agentError) throw agentError;
    agentId = agent.id;
    const { error: skillError } = await admin!.from("skills").insert({
      id: ids.skill, institution_id: institutionId, agent_id: agentId, name: "Review skill", sort_order: 1,
    });
    if (skillError) throw skillError;
    const { error: scenarioError } = await admin!.from("agent_test_scenarios").insert({
      id: ids.oldScenario,
      institution_id: institutionId,
      agent_id: agentId,
      name: "Old scenario",
      input: "Run old scenario",
      assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" },
    });
    if (scenarioError) throw scenarioError;
    const { error: runError } = await admin!.from("sandbox_runs").insert({
      id: ids.run,
      institution_id: institutionId,
      agent_id: agentId,
      scenario_id: ids.oldScenario,
      target: "draft",
      input: "Run old scenario",
      response: "Historical response",
      status: "passed",
      created_by: userId,
    });
    if (runError) throw runError;

    const vector = `[${Array.from({ length: 768 }, () => 1).join(",")}]`;
    for (const [sourceId, title] of [[ids.sourceA, "Snapshot source"], [ids.sourceB, "Live draft source"]] as const) {
      const { error: sourceError } = await admin!.from("knowledge_sources").insert({
        id: sourceId, institution_id: institutionId, kind: "text", title, content_text: title, status: "ready", created_by: userId,
      });
      if (sourceError) throw sourceError;
      const { data: revision, error: revisionError } = await admin!.from("knowledge_source_revisions").insert({
        institution_id: institutionId, source_id: sourceId, revision_number: 1, status: "ready", chunk_count: 1, content_checksum: crypto.randomUUID().replaceAll("-", ""),
      }).select("id").single();
      if (revisionError) throw revisionError;
      const { error: chunkError } = await admin!.from("knowledge_chunks").insert({
        institution_id: institutionId, source_id: sourceId, revision_id: revision.id, chunk_index: 0,
        content: title, checksum: crypto.randomUUID().replaceAll("-", ""), embedding: vector, location: { section: title },
      });
      if (chunkError) throw chunkError;
      const { error: activateError } = await admin!.from("knowledge_sources").update({ active_revision_id: revision.id }).eq("id", sourceId);
      if (activateError) throw activateError;
    }
    const { error: scopeError } = await admin!.from("agent_knowledge_scopes").insert({
      institution_id: institutionId, agent_id: agentId, skill_id: ids.skill, source_id: ids.sourceB,
    });
    if (scopeError) throw scopeError;
  });

  afterAll(async () => {
    if (!admin) return;
    if (institutionId) {
      await admin.from("audit_events").delete().eq("institution_id", institutionId);
      await admin.from("institutions").delete().eq("id", institutionId);
    }
    if (userId) await admin.auth.admin.deleteUser(userId);
  });

  it("retrieves only immutable snapshot source IDs even when live scopes diverge", async () => {
    const rpc = admin!.rpc.bind(admin!) as unknown as (name: string, args: Record<string, unknown>) => Promise<{
      data: Array<{ source_id: string; source_title: string }> | null;
      error: { code?: string; message: string } | null;
    }>;
    const { data, error } = await rpc("match_knowledge_chunks_for_sources", {
      target_institution_id: institutionId,
      allowed_source_ids: [ids.sourceA],
      query_embedding: `[${Array.from({ length: 768 }, () => 1).join(",")}]`,
      similarity_threshold: 0.55,
      result_limit: 6,
    });
    expect(error).toBeNull();
    expect(data).toEqual([expect.objectContaining({ source_id: ids.sourceA, source_title: "Snapshot source" })]);
  });

  it("replaces scenarios after a saved-scenario run without deleting immutable run history", async () => {
    const replacement: AgentDraft = {
      id: agentId,
      institutionId,
      name: "Review agent updated",
      description: "",
      instructions: "Grounded",
      fallbackMessage: "Fallback",
      lockVersion: 1,
      skills: [{ id: ids.newSkill, name: "New skill", description: "", instructions: "", active: true, sortOrder: 1, fields: [], knowledge: [], tools: [], packageRevisionId: null }],
      agentKnowledge: [],
      scenarios: [{
        id: ids.newScenario,
        name: "Replacement scenario",
        input: "Run replacement",
        required: true,
        sortOrder: 1,
        assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" },
      }],
    };
    const { data, error } = await admin!.rpc("save_agent_draft", {
      actor_id: userId,
      target_institution_id: institutionId,
      expected_lock_version: 1,
      draft: replacement as unknown as Json,
    }).retry(false);
    expect(error).toBeNull();
    expect(data).toBe(2);
    const { data: historicalRun, error: historyError } = await admin!.from("sandbox_runs")
      .select("id,scenario_id,input,response")
      .eq("id", ids.run)
      .single();
    expect(historyError).toBeNull();
    expect(historicalRun).toEqual({ id: ids.run, scenario_id: null, input: "Run old scenario", response: "Historical response" });
    const { data: scenarios, error: scenariosError } = await admin!.from("agent_test_scenarios")
      .select("id,name")
      .eq("agent_id", agentId);
    expect(scenariosError).toBeNull();
    expect(scenarios).toEqual([{ id: ids.newScenario, name: "Replacement scenario" }]);
  });
});
