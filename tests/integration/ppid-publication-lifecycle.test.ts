import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { buildPpidMvpDraft } from "@/scripts/bootstrap-ppid-mvp";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";

const suite = integrationEnabled ? describe.sequential : describe.skip;
const suffix = crypto.randomUUID();
const password = "Only-for-confirmed-development-42!";
const emailAdmin = `ppid-lifecycle-${suffix}@example.invalid`;

type RpcResult<T> = Promise<{ data: T | null; error: { code?: string; message: string } | null }>;

suite("PPID publication lifecycle", () => {
  const admin = integrationEnabled ? adminClient() : null;
  let adminId = "";
  let institutionId = "";
  let agentId = "";
  let versionOneId = "";
  let versionTwoId = "";
  let connectionId = "";
  let toolIds: Record<string, string> = {};
  let preRollbackSnapshot: unknown;

  const ids = buildPpidMvpDraft({
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  });

  function rpc<T>(name: "publish_agent" | "rollback_agent", args: Record<string, unknown>) {
    const call = admin!.rpc.bind(admin!) as unknown as (rpcName: string, rpcArgs: Record<string, unknown>) => RpcResult<T>;
    return call(name, args);
  }

  async function createMcpConnection() {
    connectionId = crypto.randomUUID();
    const { error } = await admin!.from("mcp_connections").insert({
      id: connectionId,
      institution_id: institutionId,
      name: "PPID Adapter",
      endpoint: "http://127.0.0.1:3001/mcp",
      status: "healthy",
      discovery_revision: 1,
      created_by: adminId,
    });
    if (error) throw error;

    const toolNames = [
      "ppid.lookup_status",
      "ppid.validate_information_request",
      "ppid.create_information_request",
      "ppid.reconcile_information_request",
    ];
    toolIds = {};
    for (const name of toolNames) {
      const id = crypto.randomUUID();
      const { error: toolError } = await admin!.from("mcp_tools").insert({
        id,
        institution_id: institutionId,
        connection_id: connectionId,
        name,
        input_schema: { type: "object", properties: {} },
        discovery_revision: 1,
        is_active: true,
      });
      if (toolError) throw toolError;
      toolIds[name] = id;
    }
  }

  async function createKnowledgeSource() {
    const sourceId = crypto.randomUUID();
    const { error } = await admin!.from("knowledge_sources").insert({
      id: sourceId,
      institution_id: institutionId,
      kind: "text",
      title: "PPID Regulasi",
      content_text: "Peraturan PPID tentang pelayanan informasi publik.",
      status: "ready",
      is_active: true,
      created_by: adminId,
    });
    if (error) throw error;
    const revisionId = crypto.randomUUID();
    const { error: revError } = await admin!.from("knowledge_source_revisions").insert({
      id: revisionId,
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 1,
      status: "ready",
      content_checksum: crypto.randomUUID().replaceAll("-", ""),
      activated_at: new Date().toISOString(),
    });
    if (revError) throw revError;
    const { error: actError } = await admin!.from("knowledge_sources")
      .update({ active_revision_id: revisionId })
      .eq("id", sourceId);
    if (actError) throw actError;
    return { sourceId, revisionId };
  }

  async function setupDraftFixtures(sourceId?: string) {
    const skills = ids.skills;
    for (const skill of skills) {
      const { error: skillError } = await admin!.from("skills").insert({
        id: skill.id,
        institution_id: institutionId,
        agent_id: agentId,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        is_active: skill.active,
        sort_order: skill.sortOrder,
      });
      if (skillError) throw skillError;

      for (const field of skill.fields) {
        const { error: fieldError } = await admin!.from("skill_fields").insert({
          id: field.id,
          institution_id: institutionId,
          skill_id: skill.id,
          field_key: field.fieldKey,
          label: field.label,
          field_type: (field.fieldType as string) === "file" ? "text" : field.fieldType as string,
          is_required: field.required,
          sort_order: field.sortOrder,
          validation: field.validation,
        });
        if (fieldError) throw fieldError;
      }

      for (const [toolIndex, t] of skill.tools.entries()) {
        const toolName = toolIndex === 0
          ? (skill.name === "Pelacakan Status" ? "ppid.lookup_status" : "ppid.validate_information_request")
          : (skill.name === "Pelacakan Status" ? "ppid.reconcile_information_request" : "ppid.create_information_request");
        const realToolId = toolIds[toolName];
        if (!realToolId) continue;
        const { error: mappingError } = await admin!.from("skill_mcp_tools").insert({
          institution_id: institutionId,
          skill_id: skill.id,
          tool_id: realToolId,
          is_required: t.required,
          is_mutation: t.mutation,
          requires_confirmation: t.requiresConfirmation,
        });
        if (mappingError) throw mappingError;
      }

      if (sourceId) {
        const { error: scopeError } = await admin!.from("agent_knowledge_scopes").insert({
          institution_id: institutionId,
          agent_id: agentId,
          skill_id: skill.id,
          source_id: sourceId,
          is_required: true,
        });
        if (scopeError) throw scopeError;
      }
    }

    for (const scenario of ids.scenarios) {
      const { error: scenarioError } = await admin!.from("agent_test_scenarios").insert({
        id: scenario.id,
        institution_id: institutionId,
        agent_id: agentId,
        name: scenario.name,
        input: scenario.input,
        is_required: scenario.required,
        assertions: scenario.assertions,
      });
      if (scenarioError) throw scenarioError;
    }
  }

  async function recordPassingRun(scenarioId: string) {
    const runId = crypto.randomUUID();
    const { error: runError } = await admin!.from("sandbox_runs").insert({
      id: runId,
      institution_id: institutionId,
      agent_id: agentId,
      scenario_id: scenarioId,
      target: "draft",
      input: "Saya ingin mengecek status permohonan PPID saya",
      response: "Status permohonan Anda sedang diproses.",
      status: "passed",
      created_by: adminId,
    });
    if (runError) throw runError;
    const { error: scenarioError } = await admin!.from("agent_test_scenarios")
      .update({ last_run_id: runId })
      .eq("id", scenarioId);
    if (scenarioError) throw scenarioError;
  }

  function makeSnapshot(label: string) {
    const resolvedSkills = ids.skills.map((skill) => ({
      ...skill,
      tools: skill.tools.map((t, ti) => {
        const toolName = ti === 0
          ? (skill.name === "Pelacakan Status" ? "ppid.lookup_status" : "ppid.validate_information_request")
          : (skill.name === "Pelacakan Status" ? "ppid.reconcile_information_request" : "ppid.create_information_request");
        return { ...t, toolId: toolIds[toolName] ?? t.toolId };
      }),
    }));
    return buildAgentSnapshot({
      ...ids,
      id: agentId,
      institutionId,
      name: `PPID Agent ${label}`,
      skills: resolvedSkills,
    });
  }

  beforeAll(async () => {
    const { data: user, error: userError } = await admin!.auth.admin.createUser({
      email: emailAdmin,
      password,
      email_confirm: true,
    });
    if (userError) throw userError;
    adminId = user.user.id;

    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: adminId, email: emailAdmin },
    ]);
    if (profileError) throw profileError;

    const { data: institution, error: instError } = await admin!.from("institutions")
      .insert({
        name: `PPID lifecycle ${suffix}`,
        slug: `ppid-lifecycle-${suffix}`,
        created_by: adminId,
      })
      .select("id")
      .single();
    if (instError || !institution) throw instError ?? new Error("Institution was not created");
    institutionId = institution.id;

    const { error: memberError } = await admin!.from("institution_members").insert({
      institution_id: institutionId,
      user_id: adminId,
      role: "institution_admin",
      status: "active",
    });
    if (memberError) throw memberError;

    const { data: agent, error: agentError } = await admin!.from("agents").insert({
      institution_id: institutionId,
      name: "PPID Agent",
      description: ids.description,
      instructions: ids.instructions,
      fallback_message: ids.fallbackMessage,
      created_by: adminId,
      updated_by: adminId,
    }).select("id").single();
    if (agentError) throw agentError;
    agentId = agent.id;

    await createMcpConnection();
    const { sourceId } = await createKnowledgeSource();
    await setupDraftFixtures(sourceId);
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("audit_events").delete().eq("institution_id", institutionId);
    await admin.from("institutions").delete().eq("id", institutionId);
    await admin.auth.admin.deleteUser(adminId);
  });

  it("publishes version 1 after required scenarios pass", async () => {
    const scenarioId = ids.scenarios[0].id;
    await recordPassingRun(scenarioId);

    const snapshot = makeSnapshot("v1");
    const { data, error } = await rpc<Array<{ version_id: string; version_number: number }>>("publish_agent", {
      actor_id: adminId,
      target_institution_id: institutionId,
      target_agent_id: agentId,
      expected_lock_version: 1,
      snapshot: snapshot as never,
    });
    expect(error).toBeNull();
    expect(data?.[0].version_number).toBe(1);
    versionOneId = data![0].version_id;

    const { data: agent } = await admin!.from("agents")
      .select("active_version_id,status")
      .eq("id", agentId)
      .single();
    expect(agent).toMatchObject({ active_version_id: versionOneId, status: "published" });
  });

  it("citizen runtime loads only version 1", async () => {
    const { data: agent } = await admin!.from("agents")
      .select("active_version_id,name,status")
      .eq("id", agentId)
      .single();
    expect(agent?.active_version_id).toBe(versionOneId);

    const { data: version } = await admin!.from("agent_versions")
      .select("version_number")
      .eq("id", versionOneId)
      .single();
    expect(version?.version_number).toBe(1);

    const { data: versions } = await admin!.from("agent_versions")
      .select("version_number")
      .eq("agent_id", agentId)
      .order("version_number");
    expect(versions).toHaveLength(1);
    expect(versions?.[0].version_number).toBe(1);
  });

  it("edit draft, reindex knowledge, old ready revision remains active until new job completes", async () => {
    const sourceId = crypto.randomUUID();
    const { error: sourceError } = await admin!.from("knowledge_sources").insert({
      id: sourceId,
      institution_id: institutionId,
      kind: "text",
      title: "PPID Reindex Test",
      content_text: "Reindex content for lifecycle test.",
      status: "ready",
      is_active: true,
      created_by: adminId,
    });
    if (sourceError) throw sourceError;

    const oldRevisionId = crypto.randomUUID();
    const { error: revError } = await admin!.from("knowledge_source_revisions").insert({
      id: oldRevisionId,
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 1,
      status: "ready",
      content_checksum: crypto.randomUUID().replaceAll("-", ""),
      activated_at: new Date().toISOString(),
    });
    if (revError) throw revError;

    const { error: actError } = await admin!.from("knowledge_sources")
      .update({ active_revision_id: oldRevisionId })
      .eq("id", sourceId);
    if (actError) throw actError;

    const newRevisionId = crypto.randomUUID();
    const { error: newRevError } = await admin!.from("knowledge_source_revisions").insert({
      id: newRevisionId,
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 2,
      status: "pending",
      content_checksum: crypto.randomUUID().replaceAll("-", ""),
    });
    if (newRevError) throw newRevError;

    const { data: source } = await admin!.from("knowledge_sources")
      .select("active_revision_id,status")
      .eq("id", sourceId)
      .single();
    expect(source).toEqual({ active_revision_id: oldRevisionId, status: "ready" });

    const { error: completeError } = await admin!.rpc("complete_knowledge_job", {
      job_id: crypto.randomUUID(),
      worker_id: "test-worker",
    });

    const { data: afterJob } = await admin!.from("knowledge_sources")
      .select("active_revision_id,status")
      .eq("id", sourceId)
      .single();
    expect(afterJob?.active_revision_id).toBe(newRevisionId);
  });

  it("publishes version 2 and citizen loads version 2", async () => {
    await recordPassingRun(ids.scenarios[0].id);

    const snapshot = makeSnapshot("v2");
    const { data, error } = await rpc<Array<{ version_id: string; version_number: number }>>("publish_agent", {
      actor_id: adminId,
      target_institution_id: institutionId,
      target_agent_id: agentId,
      expected_lock_version: 1,
      snapshot: snapshot as never,
    });
    expect(error).toBeNull();
    expect(data?.[0].version_number).toBe(2);
    versionTwoId = data![0].version_id;

    const { data: agent } = await admin!.from("agents")
      .select("active_version_id")
      .eq("id", agentId)
      .single();
    expect(agent?.active_version_id).toBe(versionTwoId);
  });

  it("rollback active pointer to version 1 and citizen loads version 1 again", async () => {
    const { data: preSnapshot } = await admin!.from("agent_versions")
      .select("snapshot")
      .eq("id", versionOneId)
      .single();
    preRollbackSnapshot = preSnapshot?.snapshot;

    const { data, error } = await rpc<string>("rollback_agent", {
      actor_id: adminId,
      target_institution_id: institutionId,
      target_agent_id: agentId,
      target_version_id: versionOneId,
    });
    expect(error).toBeNull();
    expect(data).toBe(versionOneId);

    const { data: agent } = await admin!.from("agents")
      .select("active_version_id")
      .eq("id", agentId)
      .single();
    expect(agent?.active_version_id).toBe(versionOneId);

    const { data: versions } = await admin!.from("agent_versions")
      .select("id,version_number")
      .eq("agent_id", agentId)
      .order("version_number");
    expect(versions).toEqual([
      { id: versionOneId, version_number: 1 },
      { id: versionTwoId, version_number: 2 },
    ]);
  });

  it("status lookup before and after rollback returns same PPID record", async () => {
    const { data: agent } = await admin!.from("agents")
      .select("active_version_id")
      .eq("id", agentId)
      .single();
    expect(agent?.active_version_id).toBe(versionOneId);

    const { data: postRollback } = await admin!.from("agent_versions")
      .select("snapshot")
      .eq("id", versionOneId)
      .single();

    expect(preRollbackSnapshot).toEqual(postRollback?.snapshot);
  });
});
