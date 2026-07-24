import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe.sequential : describe.skip;
const suffix = crypto.randomUUID();
const password = "Only-for-confirmed-development-42!";
const managementToken = process.env.SUPABASE_ACCESS_TOKEN;
const projectRef = process.env.SUPABASE_PROJECT_REF;
const emailAdminA = `publication-admin-a-${suffix}@example.invalid`;
const emailAdminB = `publication-admin-b-${suffix}@example.invalid`;
const ids = {
  skill: crypto.randomUUID(),
  field: crypto.randomUUID(),
  source: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  connection: crypto.randomUUID(),
  tool: crypto.randomUUID(),
  scenario: crypto.randomUUID(),
};

type RpcResult<T> = Promise<{ data: T | null; error: { code?: string; message: string } | null }>;

suite("hosted atomic agent publication", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  let adminAId = "";
  let adminBId = "";
  let institutionAId = "";
  let institutionBId = "";
  let agentAId = "";
  let versionOneId = "";
  let versionTwoId = "";

  function rpc<T>(name: "publish_agent" | "rollback_agent", args: Record<string, unknown>) {
    const call = admin!.rpc.bind(admin!) as unknown as (rpcName: string, rpcArgs: Record<string, unknown>) => RpcResult<T>;
    return call(name, args);
  }

  async function executeSql(query: string) {
    if (!managementToken || !projectRef) {
      throw new Error("Nested-trigger regression requires SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF.");
    }
    const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${managementToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) throw new Error(`SQL execution failed (${response.status}): ${await response.text()}`);
    return response.json() as Promise<Array<{ version_blocked: boolean; audit_blocked: boolean; cascade_worked: boolean }>>;
  }

  function snapshot(label: string) {
    return {
      schemaVersion: 1,
      model: "gemma4:31b",
      embeddingModel: "nomic-embed-text",
      id: agentAId,
      name: `Publication agent ${label}`,
      description: "Melayani pengujian publikasi atomik.",
      instructions: "Jawab berdasarkan sumber resmi.",
      fallbackMessage: "Informasi belum tersedia.",
      skills: [{
        id: ids.skill,
        name: "Publication skill",
        description: "",
        instructions: "",
        active: true,
        sortOrder: 1,
        fields: [{
          id: ids.field,
          fieldKey: "email",
          label: "Email",
          fieldType: "email",
          required: true,
          sortOrder: 1,
          validation: { minLength: 3, maxLength: 120, pattern: "^.+@.+$" },
        }],
        knowledge: [{ sourceId: ids.source, required: true }],
        tools: [{ toolId: ids.tool, required: true, mutation: false, requiresConfirmation: false }],
      }],
      agentKnowledge: [],
      scenarios: [{
        id: ids.scenario,
        name: "Required scenario",
        input: "Berikan jawaban resmi",
        required: true,
        assertions: { citationRequired: true, allowedToolIds: [ids.tool], deniedToolIds: [], expectedStatus: "passed" },
      }],
    };
  }

  async function recordPassingRun() {
    const runId = crypto.randomUUID();
    const { error: runError } = await admin!.from("sandbox_runs").insert({
      id: runId,
      institution_id: institutionAId,
      agent_id: agentAId,
      scenario_id: ids.scenario,
      target: "draft",
      input: "Berikan jawaban resmi",
      response: "Jawaban lulus",
      status: "passed",
      created_by: adminAId,
    });
    if (runError) throw runError;
    const { error: scenarioError } = await admin!.from("agent_test_scenarios")
      .update({ last_run_id: runId })
      .eq("id", ids.scenario);
    if (scenarioError) throw scenarioError;
  }

  beforeAll(async () => {
    for (const email of [emailAdminA, emailAdminB]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    [adminAId, adminBId] = userIds;
    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: adminAId, email: emailAdminA },
      { id: adminBId, email: emailAdminB },
    ]);
    if (profileError) throw profileError;
    const { data: institutions, error: institutionError } = await admin!.from("institutions").insert([
      { name: `Publication tenant A ${suffix}`, slug: `publication-a-${suffix}`, created_by: adminAId },
      { name: `Publication tenant B ${suffix}`, slug: `publication-b-${suffix}`, created_by: adminBId },
    ]).select("id");
    if (institutionError || !institutions) throw institutionError ?? new Error("Publication institutions were not created.");
    institutionIds.push(...institutions.map((institution) => institution.id));
    [institutionAId, institutionBId] = institutionIds;
    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionAId, user_id: adminAId, role: "institution_admin", status: "active" },
      { institution_id: institutionBId, user_id: adminBId, role: "institution_admin", status: "active" },
    ]);
    if (membershipError) throw membershipError;
    const { data: agent, error: agentError } = await admin!.from("agents").insert({
      institution_id: institutionAId,
      name: "Publication agent",
      description: "Melayani pengujian publikasi atomik.",
      instructions: "Jawab berdasarkan sumber resmi.",
      fallback_message: "Informasi belum tersedia.",
      created_by: adminAId,
      updated_by: adminAId,
    }).select("id").single();
    if (agentError) throw agentError;
    agentAId = agent.id;
    const { error: skillError } = await admin!.from("skills").insert({
      id: ids.skill,
      institution_id: institutionAId,
      agent_id: agentAId,
      name: "Publication skill",
      is_active: true,
      sort_order: 1,
    });
    if (skillError) throw skillError;
    const { error: fieldError } = await admin!.from("skill_fields").insert({
      id: ids.field,
      institution_id: institutionAId,
      skill_id: ids.skill,
      field_key: "email",
      label: "Email",
      field_type: "email",
      is_required: true,
      sort_order: 1,
      validation: { minLength: 3, maxLength: 120, pattern: "^.+@.+$" },
    });
    if (fieldError) throw fieldError;
    const { error: sourceError } = await admin!.from("knowledge_sources").insert({
      id: ids.source,
      institution_id: institutionAId,
      kind: "text",
      title: "Publication source",
      content_text: "Official publication source",
      status: "ready",
      is_active: true,
      created_by: adminAId,
    });
    if (sourceError) throw sourceError;
    const { error: revisionError } = await admin!.from("knowledge_source_revisions").insert({
      id: ids.revision,
      institution_id: institutionAId,
      source_id: ids.source,
      revision_number: 1,
      status: "ready",
      content_checksum: crypto.randomUUID().replaceAll("-", ""),
      activated_at: new Date().toISOString(),
    });
    if (revisionError) throw revisionError;
    const { error: activateError } = await admin!.from("knowledge_sources").update({ active_revision_id: ids.revision }).eq("id", ids.source);
    if (activateError) throw activateError;
    const { error: scopeError } = await admin!.from("agent_knowledge_scopes").insert({
      institution_id: institutionAId,
      agent_id: agentAId,
      skill_id: ids.skill,
      source_id: ids.source,
      is_required: true,
    });
    if (scopeError) throw scopeError;
    const { error: connectionError } = await admin!.from("mcp_connections").insert({
      id: ids.connection,
      institution_id: institutionAId,
      name: "Publication MCP",
      endpoint: "https://publication.example.invalid/mcp",
      status: "healthy",
      discovery_revision: 1,
      created_by: adminAId,
    });
    if (connectionError) throw connectionError;
    const { error: toolError } = await admin!.from("mcp_tools").insert({
      id: ids.tool,
      institution_id: institutionAId,
      connection_id: ids.connection,
      name: "publication_lookup",
      input_schema: {},
      discovery_revision: 1,
      is_active: true,
    });
    if (toolError) throw toolError;
    const { error: mappingError } = await admin!.from("skill_mcp_tools").insert({
      institution_id: institutionAId,
      skill_id: ids.skill,
      tool_id: ids.tool,
      is_required: true,
    });
    if (mappingError) throw mappingError;
    const { error: scenarioError } = await admin!.from("agent_test_scenarios").insert({
      id: ids.scenario,
      institution_id: institutionAId,
      agent_id: agentAId,
      name: "Required scenario",
      input: "Berikan jawaban resmi",
      is_required: true,
      assertions: { citationRequired: true, allowedToolIds: [ids.tool], deniedToolIds: [], expectedStatus: "passed" },
    });
    if (scenarioError) throw scenarioError;
    await recordPassingRun();
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("audit_events").delete().in("institution_id", institutionIds);
    for (const institutionId of institutionIds) await admin.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("serializes concurrent publication attempts without duplicate version numbers", async () => {
    const args = {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      target_agent_id: agentAId,
      expected_lock_version: 1,
      snapshot: snapshot("concurrent"),
    };
    const results = await Promise.all([rpc<Array<{ version_id: string; version_number: number }>>("publish_agent", args), rpc<Array<{ version_id: string; version_number: number }>>("publish_agent", args)]);
    expect(results.filter((result) => result.error === null)).toHaveLength(1);
    const { data: versions, error } = await admin!.from("agent_versions").select("id,version_number").eq("agent_id", agentAId).order("version_number");
    expect(error).toBeNull();
    expect(versions?.map((version) => version.version_number)).toEqual([1]);
    versionOneId = versions![0].id;
  });

  it("creates snapshot, active pointer, status, and minimal audit metadata atomically", async () => {
    const { data: agent, error: agentError } = await admin!.from("agents").select("active_version_id,status,lock_version").eq("id", agentAId).single();
    expect(agentError).toBeNull();
    expect(agent).toEqual({ active_version_id: versionOneId, status: "published", lock_version: 1 });
    const { data: version, error: versionError } = await admin!.from("agent_versions").select("snapshot,published_by").eq("id", versionOneId).single();
    expect(versionError).toBeNull();
    expect(version).toEqual({ snapshot: snapshot("concurrent"), published_by: adminAId });
    const { data: audit, error: auditError } = await admin!.from("audit_events")
      .select("action,object_type,object_id,result,metadata")
      .eq("institution_id", institutionAId)
      .eq("action", "agent.published")
      .single();
    expect(auditError).toBeNull();
    expect(audit).toEqual({ action: "agent.published", object_type: "agent", object_id: agentAId, result: "success", metadata: { versionNumber: 1 } });
  });

  it("rolls back every database change when a fresh snapshot is forbidden", async () => {
    const [{ count: versionsBefore }, { count: auditsBefore }, { data: agentBefore }] = await Promise.all([
      admin!.from("agent_versions").select("id", { count: "exact", head: true }).eq("agent_id", agentAId),
      admin!.from("audit_events").select("id", { count: "exact", head: true }).eq("institution_id", institutionAId),
      admin!.from("agents").select("active_version_id,status,updated_at,lock_version").eq("id", agentAId).single(),
    ]);
    const { error } = await rpc("publish_agent", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      target_agent_id: agentAId,
      expected_lock_version: 1,
      snapshot: { ...snapshot("forbidden"), nested: { endpoint: "https://secret.invalid" } },
    });
    expect(error?.message).toContain("FORBIDDEN_SNAPSHOT_KEY");
    const [{ count: versionsAfter }, { count: auditsAfter }, { data: agentAfter }] = await Promise.all([
      admin!.from("agent_versions").select("id", { count: "exact", head: true }).eq("agent_id", agentAId),
      admin!.from("audit_events").select("id", { count: "exact", head: true }).eq("institution_id", institutionAId),
      admin!.from("agents").select("active_version_id,status,updated_at,lock_version").eq("id", agentAId).single(),
    ]);
    expect({ versionsAfter, auditsAfter, agentAfter }).toEqual({ versionsAfter: versionsBefore, auditsAfter: auditsBefore, agentAfter: agentBefore });
  });

  it("publishes a later immutable version after the draft scenario is rerun", async () => {
    await recordPassingRun();
    const { data, error } = await rpc<Array<{ version_id: string; version_number: number }>>("publish_agent", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      target_agent_id: agentAId,
      expected_lock_version: 1,
      snapshot: snapshot("second"),
    });
    expect(error).toBeNull();
    expect(data?.[0].version_number).toBe(2);
    versionTwoId = data![0].version_id;
  });

  it("rejects update and delete mutations on versions and audit rows", async () => {
    const { error: updateVersion } = await admin!.from("agent_versions").update({ snapshot: snapshot("mutated") }).eq("id", versionOneId);
    const { error: deleteVersion } = await admin!.from("agent_versions").delete().eq("id", versionOneId);
    const { data: audit } = await admin!.from("audit_events").select("id").eq("institution_id", institutionAId).eq("action", "agent.published").limit(1).single();
    const { error: updateAudit } = await admin!.from("audit_events").update({ metadata: { changed: true } }).eq("id", audit!.id);
    const { error: deleteAudit } = await admin!.from("audit_events").delete().eq("id", audit!.id);
    for (const error of [updateVersion, deleteVersion, updateAudit, deleteAudit]) expect(error?.message).toContain("IMMUTABLE_ROW");
  });

  it.runIf(Boolean(managementToken && projectRef))("rejects mutations attempted from an arbitrary nested non-FK trigger", async () => {
    const { data: audit } = await admin!.from("audit_events").select("id").eq("institution_id", institutionAId).eq("action", "agent.published").limit(1).single();
    const cascadeAgentId = crypto.randomUUID();
    const cascadeVersionId = crypto.randomUUID();
    const rows = await executeSql(`
      begin;
      insert into public.agents (id, institution_id, name, description, instructions, fallback_message, created_by, updated_by)
        values ('${cascadeAgentId}', '${institutionAId}', 'Cascade probe', 'Cascade probe', 'Cascade probe', 'Cascade probe', '${adminAId}', '${adminAId}');
      insert into public.agent_versions (id, institution_id, agent_id, version_number, snapshot, published_by)
        values ('${cascadeVersionId}', '${institutionAId}', '${cascadeAgentId}', 1, '{}', '${adminAId}');
      create temporary table publication_mutation_probe (kind text primary key);
      create function pg_temp.attempt_publication_mutation() returns trigger language plpgsql as $$
      begin
        if new.kind = 'version' then
          update public.agent_versions set snapshot = snapshot || '{"nested":true}'::jsonb where id = '${versionOneId}'::uuid;
        else
          delete from public.audit_events where id = ${audit!.id};
        end if;
        return new;
      end $$;
      create trigger publication_mutation_probe_trigger after insert on publication_mutation_probe
        for each row execute function pg_temp.attempt_publication_mutation();
      do $$ begin
        begin insert into publication_mutation_probe values ('version');
        exception when sqlstate '55000' then null; end;
        begin insert into publication_mutation_probe values ('audit');
        exception when sqlstate '55000' then null; end;
      end $$;
      delete from public.agents where id = '${cascadeAgentId}';
      select
        not exists (select 1 from public.agent_versions where id = '${versionOneId}'::uuid and snapshot ? 'nested') as version_blocked,
        exists (select 1 from public.audit_events where id = ${audit!.id}) as audit_blocked,
        not exists (select 1 from public.agent_versions where id = '${cascadeVersionId}') as cascade_worked;
      rollback;
    `);
    expect(rows.at(-1)).toEqual({ version_blocked: true, audit_blocked: true, cascade_worked: true });
  });

  it("rolls back the active pointer while preserving every newer version", async () => {
    const { data, error } = await rpc<string>("rollback_agent", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      target_agent_id: agentAId,
      target_version_id: versionOneId,
    });
    expect(error).toBeNull();
    expect(data).toBe(versionOneId);
    const [{ data: agent }, { data: versions }, { data: audit }] = await Promise.all([
      admin!.from("agents").select("active_version_id,status,lock_version").eq("id", agentAId).single(),
      admin!.from("agent_versions").select("id,version_number").eq("agent_id", agentAId).order("version_number"),
      admin!.from("audit_events").select("metadata").eq("institution_id", institutionAId).eq("action", "agent.rolled_back").single(),
    ]);
    expect(agent).toEqual({ active_version_id: versionOneId, status: "published", lock_version: 1 });
    expect(versions).toEqual([{ id: versionOneId, version_number: 1 }, { id: versionTwoId, version_number: 2 }]);
    expect(audit?.metadata).toEqual({ fromVersionId: versionTwoId, toVersionId: versionOneId });
  });

  it("rejects Tenant B publishing or rolling back Tenant A and exposes neither RPC to authenticated users", async () => {
    const { error: crossPublish } = await rpc("publish_agent", {
      actor_id: adminBId,
      target_institution_id: institutionBId,
      target_agent_id: agentAId,
      expected_lock_version: 1,
      snapshot: snapshot("cross-tenant"),
    });
    const { error: crossRollback } = await rpc("rollback_agent", {
      actor_id: adminBId,
      target_institution_id: institutionBId,
      target_agent_id: agentAId,
      target_version_id: versionOneId,
    });
    expect(crossPublish).not.toBeNull();
    expect(crossRollback).not.toBeNull();
    const signedIn = await authenticatedClient(emailAdminA, password);
    const authenticatedRpc = signedIn.rpc.bind(signedIn) as unknown as (name: string, args: Record<string, unknown>) => RpcResult<unknown>;
    const { error: authenticatedError } = await authenticatedRpc("rollback_agent", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      target_agent_id: agentAId,
      target_version_id: versionOneId,
    });
    expect(authenticatedError).not.toBeNull();
  });
});
