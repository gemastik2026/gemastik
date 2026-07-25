import "server-only";

import { z } from "zod";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";
import type { AgentDraft, SkillFieldDraft, TestScenarioDraft } from "@/lib/agents/types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { evaluatePublishChecks } from "./checks";
import type {
  PublicationAgentSummary,
  PublicationState,
  PublishBlocked,
  PublishCheckContext,
  PublishedVersion,
} from "./types";

type PublicationInput = { actorId: string; institutionId: string; agentId: string };
type RollbackInput = PublicationInput & { versionId: string };

type PublishPortInput = PublicationInput & {
  expectedLockVersion: number;
  snapshot: ReturnType<typeof buildAgentSnapshot>;
};

export type PublicationPort = {
  loadContext: (institutionId: string, agentId: string) => Promise<PublishCheckContext>;
  loadVersions: (institutionId: string, agentId: string) => Promise<PublishedVersion[]>;
  loadAgents?: (institutionId: string) => Promise<PublicationAgentSummary[]>;
  publish: (input: PublishPortInput) => Promise<{ versionId: string; versionNumber: number }>;
  rollback: (input: RollbackInput) => Promise<string>;
  versionBelongsToAgent: (institutionId: string, agentId: string, versionId: string) => Promise<boolean>;
};

function publishBlocked(checks: ReturnType<typeof evaluatePublishChecks>["checks"]): PublishBlocked {
  return Object.assign(new Error("Publikasi diblokir oleh pemeriksaan draft terbaru."), {
    code: "PUBLISH_BLOCKED" as const,
    checks: checks.filter((check) => !check.passed),
  });
}

export function createPublicationService(port: PublicationPort) {
  return {
    async getState(institutionId: string, agentId: string): Promise<PublicationState> {
      const [context, versions, agents] = await Promise.all([
        port.loadContext(institutionId, agentId),
        port.loadVersions(institutionId, agentId),
        port.loadAgents?.(institutionId) ?? Promise.resolve([]),
      ]);
      const result = evaluatePublishChecks(context);
      return {
        agent: context.agent,
        agents: agents.length ? agents : [{ id: context.agent.id, name: context.agent.name }],
        checks: result.checks,
        canPublish: result.canPublish,
        versions,
        activeVersionId: versions.find((version) => version.active)?.id ?? null,
      };
    },

    async publish(input: PublicationInput) {
      const context = await port.loadContext(input.institutionId, input.agentId);
      const result = evaluatePublishChecks(context);
      if (!result.canPublish) throw publishBlocked(result.checks);
      return port.publish({
        ...input,
        expectedLockVersion: context.agent.lockVersion,
        snapshot: buildAgentSnapshot(context.agent),
      });
    },

    async rollback(input: RollbackInput) {
      const belongs = await port.versionBelongsToAgent(input.institutionId, input.agentId, input.versionId);
      if (!belongs) throw new Error("Versi tidak ditemukan pada agent dan instansi ini.");
      return port.rollback(input);
    },
  };
}

function productionPort(): PublicationPort {
  return {
    async loadContext(institutionId, agentId) {
      const targetInstitutionId = z.uuid().parse(institutionId);
      const targetAgentId = z.uuid().parse(agentId);
      const supabase = createAdminSupabase();
      const results = await Promise.all([
        supabase.from("agents").select("id,institution_id,name,description,instructions,fallback_message,lock_version,updated_at").eq("id", targetAgentId).eq("institution_id", targetInstitutionId).maybeSingle(),
        supabase.from("skills").select("id,name,description,instructions,is_active,sort_order").eq("agent_id", targetAgentId).eq("institution_id", targetInstitutionId).order("sort_order"),
        supabase.from("skill_fields").select("id,skill_id,field_key,label,field_type,is_required,sort_order,validation").eq("institution_id", targetInstitutionId).order("sort_order"),
        supabase.from("agent_knowledge_scopes").select("skill_id,source_id,is_required").eq("agent_id", targetAgentId).eq("institution_id", targetInstitutionId),
        supabase.from("skill_mcp_tools").select("skill_id,tool_id,is_required,is_mutation,requires_confirmation").eq("institution_id", targetInstitutionId),
        supabase.from("knowledge_sources").select("id,is_active,status,active_revision_id").eq("institution_id", targetInstitutionId),
        supabase.from("mcp_tools").select("id,connection_id,is_active,discovery_revision").eq("institution_id", targetInstitutionId),
        supabase.from("mcp_connections").select("id,status,discovery_revision").eq("institution_id", targetInstitutionId),
        supabase.from("agent_test_scenarios").select("id,name,input,is_required,assertions,last_run_id,sort_order").eq("agent_id", targetAgentId).eq("institution_id", targetInstitutionId).order("sort_order").order("id"),
        supabase.from("sandbox_runs").select("id,scenario_id,status,target,created_at").eq("agent_id", targetAgentId).eq("institution_id", targetInstitutionId),
        supabase.from("skill_packages").select("skill_id,active_revision_id").eq("agent_id", targetAgentId).eq("institution_id", targetInstitutionId),
      ]);
      const error = results.find((result) => result.error)?.error;
      if (error) throw error;
      const [agentResult, skillsResult, fieldsResult, scopesResult, mappingsResult, sourcesResult, toolsResult, connectionsResult, scenariosResult, runsResult, packagesResult] = results;
      const agent = agentResult.data;
      if (!agent || Array.isArray(agent)) throw new Error("Agent tidak ditemukan pada instansi ini.");
      const skills = skillsResult.data ?? [];
      const skillIds = new Set(skills.map((skill) => skill.id));
      const fields = (fieldsResult.data ?? []).filter((field) => skillIds.has(field.skill_id));
      const scopes = scopesResult.data ?? [];
      const mappings = (mappingsResult.data ?? []).filter((mapping) => skillIds.has(mapping.skill_id));
      const fieldsBySkill = new Map<string, typeof fields>();
      for (const field of fields) fieldsBySkill.set(field.skill_id, [...(fieldsBySkill.get(field.skill_id) ?? []), field]);
      const scopesBySkill = new Map<string, typeof scopes>();
      for (const scope of scopes) if (scope.skill_id) scopesBySkill.set(scope.skill_id, [...(scopesBySkill.get(scope.skill_id) ?? []), scope]);
      const mappingsBySkill = new Map<string, typeof mappings>();
      for (const mapping of mappings) mappingsBySkill.set(mapping.skill_id, [...(mappingsBySkill.get(mapping.skill_id) ?? []), mapping]);
      const packageBySkill = new Map((packagesResult.data ?? []).map((row) => [row.skill_id, row.active_revision_id]));
      const draft: AgentDraft = {
        id: agent.id,
        institutionId: agent.institution_id,
        name: agent.name,
        description: agent.description,
        instructions: agent.instructions,
        fallbackMessage: agent.fallback_message,
        lockVersion: agent.lock_version,
        skills: skills.map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          instructions: skill.instructions,
          active: skill.is_active,
          sortOrder: skill.sort_order,
          fields: (fieldsBySkill.get(skill.id) ?? []).map((field) => ({
            id: field.id,
            fieldKey: field.field_key,
            label: field.label,
            fieldType: field.field_type as SkillFieldDraft["fieldType"],
            required: field.is_required,
            sortOrder: field.sort_order,
            validation: field.validation as SkillFieldDraft["validation"],
          })),
          knowledge: (scopesBySkill.get(skill.id) ?? []).map((scope) => ({ sourceId: scope.source_id, required: scope.is_required })),
          tools: (mappingsBySkill.get(skill.id) ?? []).map((mapping) => ({
            toolId: mapping.tool_id,
            required: mapping.is_required,
            mutation: mapping.is_mutation,
            requiresConfirmation: mapping.requires_confirmation,
          })),
          packageRevisionId: packageBySkill.get(skill.id) ?? null,
        })),
        agentKnowledge: scopes.filter((scope) => scope.skill_id === null).map((scope) => ({ sourceId: scope.source_id, required: scope.is_required })),
        scenarios: (scenariosResult.data ?? []).map((scenario) => ({
          id: scenario.id,
          name: scenario.name,
          input: scenario.input,
          required: scenario.is_required,
          sortOrder: scenario.sort_order,
          assertions: scenario.assertions as TestScenarioDraft["assertions"],
        })),
      };
      const runs = new Map((runsResult.data ?? []).map((run) => [run.id, run]));
      return {
        agent: { ...draft, updatedAt: agent.updated_at },
        knowledgeSources: (sourcesResult.data ?? []).map((source) => ({ id: source.id, active: source.is_active, status: source.status, activeRevisionId: source.active_revision_id })),
        tools: (toolsResult.data ?? []).map((tool) => ({ id: tool.id, connectionId: tool.connection_id, active: tool.is_active, discoveryRevision: tool.discovery_revision })),
        connections: (connectionsResult.data ?? []).map((connection) => ({ id: connection.id, status: connection.status, discoveryRevision: connection.discovery_revision })),
        scenarioRuns: (scenariosResult.data ?? []).map((scenario) => {
          const run = scenario.last_run_id ? runs.get(scenario.last_run_id) : undefined;
          return {
            scenarioId: scenario.id,
            lastRunId: scenario.last_run_id,
            runId: run?.id ?? null,
            status: run?.status ?? null,
            target: run?.target ?? null,
            createdAt: run?.created_at ?? null,
          };
        }),
        documentPolicyMappings: [],
      };
    },

    async loadVersions(institutionId, agentId) {
      const supabase = createAdminSupabase();
      const [{ data: agent, error: agentError }, { data, error }] = await Promise.all([
        supabase.from("agents").select("active_version_id").eq("id", z.uuid().parse(agentId)).eq("institution_id", z.uuid().parse(institutionId)).single(),
        supabase.from("agent_versions").select("id,version_number,snapshot,published_by,published_at,profiles!agent_versions_published_by_fkey(display_name,email)").eq("agent_id", agentId).eq("institution_id", institutionId).order("version_number", { ascending: false }),
      ]);
      if (agentError || error || !agent) throw agentError ?? error ?? new Error("Riwayat versi tidak dapat dimuat.");
      return (data ?? []).map((version) => ({
        id: version.id,
        number: version.version_number,
        snapshot: version.snapshot,
        publisherId: version.published_by,
        publisherName: version.profiles.display_name ?? version.profiles.email,
        publishedAt: version.published_at,
        active: agent.active_version_id === version.id,
      }));
    },

    async loadAgents(institutionId) {
      const { data, error } = await createAdminSupabase().from("agents").select("id,name").eq("institution_id", z.uuid().parse(institutionId)).order("updated_at", { ascending: false });
      if (error) throw error;
      return data;
    },

    async publish(input) {
      const client = createAdminSupabase();
      const rpc = client.rpc.bind(client) as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: Array<{ version_id: string; version_number: number }> | null; error: Error | null }>;
      const { data, error } = await rpc("publish_agent", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        target_agent_id: input.agentId,
        expected_lock_version: input.expectedLockVersion,
        snapshot: input.snapshot,
      });
      if (error) throw error;
      const version = data?.[0];
      if (!version) throw new Error("Versi publikasi tidak dikembalikan.");
      return { versionId: version.version_id, versionNumber: version.version_number };
    },

    async rollback(input) {
      const client = createAdminSupabase();
      const rpc = client.rpc.bind(client) as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: string | null; error: Error | null }>;
      const { data, error } = await rpc("rollback_agent", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        target_agent_id: input.agentId,
        target_version_id: input.versionId,
      });
      if (error) throw error;
      if (!data) throw new Error("Versi aktif tidak dikembalikan.");
      return data;
    },

    async versionBelongsToAgent(institutionId, agentId, versionId) {
      const { data, error } = await createAdminSupabase().from("agent_versions").select("id").eq("id", z.uuid().parse(versionId)).eq("agent_id", z.uuid().parse(agentId)).eq("institution_id", z.uuid().parse(institutionId)).maybeSingle();
      if (error) throw error;
      return data !== null;
    },
  };
}

export function getPublicationState(institutionId: string, agentId: string) {
  return createPublicationService(productionPort()).getState(institutionId, agentId);
}

export function publishAgent(input: PublicationInput) {
  return createPublicationService(productionPort()).publish(input);
}

export function rollbackAgent(input: RollbackInput) {
  return createPublicationService(productionPort()).rollback(input);
}
