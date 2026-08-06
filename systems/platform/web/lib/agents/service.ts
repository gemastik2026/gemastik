import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { scopeColumns, institutionScope, type ResourceScope } from "@/lib/resources/scope";
import type { InstitutionManagementActorContext } from "@/lib/resources/management-context";
import { getSkillCollection } from "@/lib/skills/queries";
import { agentDraftSchema } from "./schema";
import type { AgentDraft, AgentLiveConfig, TestScenarioDraft } from "./types";

type EditorData = {
  agents: Array<{ id: string; name: string; status: string; updatedAt: string }>;
  draft: AgentDraft | null;
  sources: Array<{ id: string; title: string; status: string }>;
  tools: Array<{ id: string; name: string; connectionName: string; active: boolean }>;
};

type AgentIdentity = Pick<AgentDraft, "id" | "institutionId" | "name" | "description" | "instructions" | "fallbackMessage" | "lockVersion">;

export function createInitialAgentDraft(identity: AgentIdentity): AgentDraft {
  return {
    ...identity,
    skills: [{
      id: randomUUID(),
      name: "Skill utama",
      packageRevisionId: randomUUID(),
      description: "",
      instructions: "",
      active: true,
      sortOrder: 1,
      fields: [],
      knowledge: [],
      tools: [],
    }],
    agentKnowledge: [],
    scenarios: [],
  };
}

export type EditConflict = {
  code: "EDIT_CONFLICT";
  message: "Draft telah berubah. Muat ulang sebelum menyimpan.";
};

const saveInputSchema = z.object({
  actorId: z.uuid(),
  institutionId: z.uuid(),
  agentId: z.uuid(),
  expectedLockVersion: z.number().int().positive(),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1_000),
  instructions: z.string().trim().max(8_000),
  fallbackMessage: z.string().trim().min(1).max(2_000),
  scenarios: z.array(z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(200),
    input: z.string().trim().min(1).max(8_000),
    required: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
    assertions: z.object({
      citationRequired: z.boolean(),
      expectedSkillId: z.uuid().optional(),
      allowedToolIds: z.array(z.uuid()).max(100),
      deniedToolIds: z.array(z.uuid()).max(100),
      expectedStatus: z.enum(["passed", "failed"]),
    }),
  })).max(100),
});

function isEditConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === "40001" || candidate.code === "EDIT_CONFLICT" || candidate.message === "EDIT_CONFLICT";
}

function conflict(): EditConflict {
  return { code: "EDIT_CONFLICT", message: "Draft telah berubah. Muat ulang sebelum menyimpan." };
}

export async function saveLiveAgentConfig(input: {
  actorId: string;
  institutionId: string;
  agentId: string;
  expectedLockVersion: number;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  scenarios: TestScenarioDraft[];
}): Promise<{ lockVersion: number }> {
  const parsed = saveInputSchema.parse(input);
  const supabase = createAdminSupabase();
  const { ownerScope, institutionId } = scopeColumns(
    institutionScope({ institutionId: parsed.institutionId, institutionSlug: "" }),
  );
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>;
  const { data, error } = await rpc("save_live_agent_config", {
    p_actor_id: parsed.actorId,
    p_owner_scope: ownerScope,
    p_institution_id: institutionId,
    p_agent_id: parsed.agentId,
    p_expected_lock_version: parsed.expectedLockVersion,
    p_name: parsed.name,
    p_description: parsed.description,
    p_instructions: parsed.instructions,
    p_fallback_message: parsed.fallbackMessage,
    p_scenarios: parsed.scenarios as unknown as Json,
  });
  if (error) {
    if (isEditConflict(error)) throw conflict();
    throw error;
  }
  return { lockVersion: data as unknown as number };
}

export async function getAgentSkillCollection(
  management: InstitutionManagementActorContext,
  agentId: string,
): Promise<{
  agent: AgentLiveConfig;
  skills: Array<{
    id: string;
    name: string;
    description: string;
    publicationStatus: "published" | "unpublished";
    archivedAt: string | null;
    activePackageRevisionId: string;
    lockVersion: number;
    updatedAt: string;
  }>;
}> {
  const targetInstitutionId = management.scope.institutionId;
  const targetAgentId = z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const supabase = createAdminSupabase();

  const agentPromise = supabase
    .from("agents")
    .select("id,institution_id,name,description,instructions,fallback_message,lock_version")
    .eq("id", targetAgentId)
    .is("institution_id", null)
    .maybeSingle();

  const skillsPromise = getSkillCollection({
    management,
    ownerFilter: { kind: "institution", institutionId: targetInstitutionId },
    cursor: null,
  });

  const [agentResult, skillsResult] = await Promise.all([agentPromise, skillsPromise]);
  if (agentResult.error) {
    throw new Error("Data editor agent tidak dapat dimuat.");
  }
  if (!agentResult.data) throw new Error("Agent tidak ditemukan di instansi ini.");

  const agent: AgentLiveConfig = {
    id: agentResult.data.id,
    institutionId: targetInstitutionId,
    name: agentResult.data.name,
    description: agentResult.data.description,
    instructions: agentResult.data.instructions,
    fallbackMessage: agentResult.data.fallback_message,
    lockVersion: agentResult.data.lock_version,
    scenarios: [],
  };

  const skills = skillsResult.skills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    publicationStatus: skill.publicationStatus,
    archivedAt: skill.archivedAt,
    activePackageRevisionId: skill.activePackageRevisionId,
    lockVersion: skill.lockVersion,
    updatedAt: skill.updatedAt,
  }));

  return { agent, skills };
}

export async function getAgentEditorData(institutionId: string, agentId?: string): Promise<EditorData> {
  const targetInstitutionId = z.uuid().parse(institutionId);
  const supabase = createAdminSupabase();
  const agentsPromise = supabase
    .from("agents")
    .select("id,name,updated_at")
    .eq("institution_id", targetInstitutionId)
    .order("updated_at", { ascending: false });
  const sourcesPromise = supabase
    .from("knowledge_sources")
    .select("id,title,status")
    .eq("knowledge_space_id", "global")
    .eq("status", "ready")
    .eq("is_active", true)
    .order("title");
  const toolsPromise = supabase
    .from("mcp_tools")
    .select("id,name,is_active,mcp_connections!inner(name)")
    .eq("mcp_connections.institution_id", targetInstitutionId)
    .eq("is_active", true)
    .order("name");
  const agentPromise = agentId
    ? supabase
      .from("agents")
      .select("id,institution_id,name,description,instructions,fallback_message,lock_version")
      .eq("id", z.uuid().parse(agentId))
      .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const skillsPromise = agentId
    ? supabase.from("skills").select("id,name,description,instructions,package_revision_id").eq("agent_id", agentId).eq("institution_id", targetInstitutionId).order("name")
    : Promise.resolve({ data: [], error: null });
  const fieldsPromise = agentId
    ? supabase.from("skill_fields").select("id,skill_id,field_key,label,field_type,is_required,sort_order,validation").eq("institution_id", targetInstitutionId).order("sort_order")
    : Promise.resolve({ data: [], error: null });
  const scenariosPromise = agentId
    ? supabase.from("agent_test_scenarios").select("id,name,input,is_required,assertions").eq("agent_id", agentId).eq("institution_id", targetInstitutionId)
    : Promise.resolve({ data: [], error: null });

  const [agentsResult, sourcesResult, toolsResult, agentResult, skillsResult, fieldsResult, scenariosResult] = await Promise.all([
    agentsPromise, sourcesPromise, toolsPromise, agentPromise, skillsPromise, fieldsPromise, scenariosPromise,
  ]);
  if (agentsResult.error || sourcesResult.error || toolsResult.error || agentResult.error || skillsResult.error || fieldsResult.error || scenariosResult.error) {
    throw new Error("Data editor agent tidak dapat dimuat.");
  }
  if (!agentId) {
    return {
      agents: agentsResult.data.map((agent) => ({ id: agent.id, name: agent.name, status: "live" as const, updatedAt: agent.updated_at })),
      draft: null,
      sources: sourcesResult.data.map((source) => ({ id: source.id, title: source.title, status: source.status })),
      tools: toolsResult.data.map((tool) => ({ id: tool.id, name: tool.name, connectionName: tool.mcp_connections.name, active: tool.is_active })),
    };
  }
  if (!agentResult.data) throw new Error("Agent tidak ditemukan di instansi ini.");

  const fieldsBySkill = new Map<string, typeof fieldsResult.data>();
  fieldsResult.data.forEach((field) => fieldsBySkill.set(field.skill_id, [...(fieldsBySkill.get(field.skill_id) ?? []), field]));

  const identity: AgentIdentity = {
    id: agentResult.data.id,
    institutionId: targetInstitutionId,
    name: agentResult.data.name,
    description: agentResult.data.description,
    instructions: agentResult.data.instructions,
    fallbackMessage: agentResult.data.fallback_message,
    lockVersion: agentResult.data.lock_version,
  };
  const savedSkills = (skillsResult.data as unknown as Array<{ id: string; name: string; description: string | null; instructions: string | null; sort_order: number | null; package_revision_id: string | null }>).map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description ?? "",
      instructions: skill.instructions ?? "",
      active: true,
      sortOrder: skill.sort_order ?? 0,
      fields: (fieldsBySkill.get(skill.id) ?? []).map((field) => ({ id: field.id, fieldKey: field.field_key, label: field.label, fieldType: field.field_type, required: field.is_required, sortOrder: field.sort_order, validation: field.validation })),
      knowledge: [],
      tools: [],
      packageRevisionId: skill.package_revision_id ?? null,
    }));
  const draft = agentDraftSchema.parse(savedSkills.length ? {
    ...identity,
    skills: savedSkills,
    agentKnowledge: [],
    // Legacy installations may not yet have persisted `sort_order` for test
    // scenarios.  The editor contract still requires an order, so retain the
    // returned order and normalize it to a stable one-based sequence.
    scenarios: scenariosResult.data.map((scenario, index) => ({
      id: scenario.id,
      name: scenario.name,
      input: scenario.input,
      required: scenario.is_required,
      assertions: scenario.assertions,
      sortOrder: index + 1,
    })),
  } : createInitialAgentDraft(identity));

  return {
    agents: agentsResult.data.map((agent) => ({ id: agent.id, name: agent.name, status: "live" as const, updatedAt: agent.updated_at })),
    draft,
    sources: sourcesResult.data.map((source) => ({ id: source.id, title: source.title, status: source.status })),
    tools: toolsResult.data.map((tool) => ({ id: tool.id, name: tool.name, connectionName: tool.mcp_connections.name, active: tool.is_active })),
  };
}
