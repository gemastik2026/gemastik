import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { agentDraftSchema } from "./schema";
import type { AgentDraft } from "./types";

type EditorData = {
  agents: Array<{ id: string; name: string; status: "draft" | "published"; updatedAt: string }>;
  draft: AgentDraft | null;
  sources: Array<{ id: string; title: string; status: string }>;
  tools: Array<{ id: string; name: string; connectionName: string; active: boolean }>;
};

type SaveInput = {
  actorId: string;
  institutionId: string;
  draft: AgentDraft;
  expectedLockVersion: number;
};

type AgentIdentity = Pick<AgentDraft, "id" | "institutionId" | "name" | "description" | "instructions" | "fallbackMessage" | "lockVersion">;

export function createInitialAgentDraft(identity: AgentIdentity): AgentDraft {
  return {
    ...identity,
    skills: [{
      id: randomUUID(),
      name: "Skill utama",
      packageRevisionId: null,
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
  draft: agentDraftSchema,
  expectedLockVersion: z.number().int().positive(),
}).superRefine((input, context) => {
  if (input.draft.institutionId !== input.institutionId) {
    context.addIssue({ code: "custom", path: ["draft", "institutionId"], message: "Instansi draf tidak sesuai." });
  }
  if (input.draft.lockVersion !== input.expectedLockVersion) {
    context.addIssue({ code: "custom", path: ["expectedLockVersion"], message: "Versi draf tidak sesuai." });
  }
});

function isEditConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === "40001" || candidate.code === "EDIT_CONFLICT" || candidate.message === "EDIT_CONFLICT";
}

function conflict(): EditConflict {
  return { code: "EDIT_CONFLICT", message: "Draft telah berubah. Muat ulang sebelum menyimpan." };
}

export type AgentDraftSavePort = {
  saveDraft: (input: SaveInput) => Promise<number>;
};

/** A small seam around the atomic database RPC; it keeps conflict handling testable. */
export function createAgentDraftSaveService(port: AgentDraftSavePort) {
  return {
    async save(draft: AgentDraft, expectedLockVersion: number, actorId?: string, institutionId?: string) {
      const parsed = saveInputSchema.parse({
        actorId: actorId ?? "00000000-0000-4000-8000-000000000001",
        institutionId: institutionId ?? draft.institutionId,
        draft,
        expectedLockVersion,
      });
      try {
        return { lockVersion: await port.saveDraft(parsed) };
      } catch (error) {
        if (isEditConflict(error)) throw conflict();
        throw error;
      }
    },
  };
}

export async function getAgentEditorData(institutionId: string, agentId?: string): Promise<EditorData> {
  const targetInstitutionId = z.uuid().parse(institutionId);
  const supabase = createAdminSupabase();
  const agentsPromise = supabase
    .from("agents")
    .select("id,name,status,updated_at")
    .eq("institution_id", targetInstitutionId)
    .order("updated_at", { ascending: false });
  const sourcesPromise = supabase
    .from("knowledge_sources")
    .select("id,title,status")
    .eq("institution_id", targetInstitutionId)
    .eq("status", "ready")
    .eq("is_active", true)
    .order("title");
  const toolsPromise = supabase
    .from("mcp_tools")
    .select("id,name,is_active,mcp_connections!inner(name)")
    .eq("institution_id", targetInstitutionId)
    .eq("is_active", true)
    .order("name");
  const agentPromise = agentId
    ? supabase
      .from("agents")
      .select("id,institution_id,name,description,instructions,fallback_message,lock_version")
      .eq("id", z.uuid().parse(agentId))
      .eq("institution_id", targetInstitutionId)
      .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const skillsPromise = agentId
    ? supabase.from("skills").select("id,name,description,instructions,is_active,sort_order").eq("agent_id", agentId).eq("institution_id", targetInstitutionId).order("sort_order")
    : Promise.resolve({ data: [], error: null });
  const fieldsPromise = agentId
    ? supabase.from("skill_fields").select("id,skill_id,field_key,label,field_type,is_required,sort_order,validation").eq("institution_id", targetInstitutionId).order("sort_order")
    : Promise.resolve({ data: [], error: null });
  const scopesPromise = agentId
    ? supabase.from("agent_knowledge_scopes").select("skill_id,source_id,is_required").eq("agent_id", agentId).eq("institution_id", targetInstitutionId)
    : Promise.resolve({ data: [], error: null });
  const mappingsPromise = agentId
    ? supabase.from("skill_mcp_tools").select("skill_id,tool_id,is_required,is_mutation,requires_confirmation").eq("institution_id", targetInstitutionId)
    : Promise.resolve({ data: [], error: null });
  const scenariosPromise = agentId
    ? supabase.from("agent_test_scenarios").select("id,name,input,is_required,assertions").eq("agent_id", agentId).eq("institution_id", targetInstitutionId)
    : Promise.resolve({ data: [], error: null });
  const packagesPromise = agentId
    ? supabase.from("skill_packages").select("skill_id,active_revision_id").eq("agent_id", agentId).eq("institution_id", targetInstitutionId)
    : Promise.resolve({ data: [], error: null });

  const [agentsResult, sourcesResult, toolsResult, agentResult, skillsResult, fieldsResult, scopesResult, mappingsResult, scenariosResult, packagesResult] = await Promise.all([
    agentsPromise, sourcesPromise, toolsPromise, agentPromise, skillsPromise, fieldsPromise, scopesPromise, mappingsPromise, scenariosPromise, packagesPromise,
  ]);
  if (agentsResult.error || sourcesResult.error || toolsResult.error || agentResult.error || skillsResult.error || fieldsResult.error || scopesResult.error || mappingsResult.error || scenariosResult.error || packagesResult.error) {
    throw new Error("Data editor agent tidak dapat dimuat.");
  }
  if (!agentId) {
    return {
      agents: agentsResult.data.map((agent) => ({ id: agent.id, name: agent.name, status: agent.status, updatedAt: agent.updated_at })),
      draft: null,
      sources: sourcesResult.data.map((source) => ({ id: source.id, title: source.title, status: source.status })),
      tools: toolsResult.data.map((tool) => ({ id: tool.id, name: tool.name, connectionName: tool.mcp_connections.name, active: tool.is_active })),
    };
  }
  if (!agentResult.data) throw new Error("Agent tidak ditemukan di instansi ini.");

  const fieldsBySkill = new Map<string, typeof fieldsResult.data>();
  fieldsResult.data.forEach((field) => fieldsBySkill.set(field.skill_id, [...(fieldsBySkill.get(field.skill_id) ?? []), field]));
  const scopesBySkill = new Map<string, typeof scopesResult.data>();
  const agentKnowledge = scopesResult.data.filter((scope) => scope.skill_id === null).map((scope) => ({ sourceId: scope.source_id, required: scope.is_required }));
  scopesResult.data.filter((scope) => scope.skill_id).forEach((scope) => {
    const skillId = scope.skill_id!;
    scopesBySkill.set(skillId, [...(scopesBySkill.get(skillId) ?? []), scope]);
  });
  const toolsBySkill = new Map<string, typeof mappingsResult.data>();
  mappingsResult.data.forEach((mapping) => toolsBySkill.set(mapping.skill_id, [...(toolsBySkill.get(mapping.skill_id) ?? []), mapping]));
  const packageBySkill = new Map((packagesResult.data ?? []).map((row) => [row.skill_id, row.active_revision_id]));

  const identity: AgentIdentity = {
    id: agentResult.data.id,
    institutionId: agentResult.data.institution_id,
    name: agentResult.data.name,
    description: agentResult.data.description,
    instructions: agentResult.data.instructions,
    fallbackMessage: agentResult.data.fallback_message,
    lockVersion: agentResult.data.lock_version,
  };
  const savedSkills = skillsResult.data.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      active: skill.is_active,
      sortOrder: skill.sort_order,
      fields: (fieldsBySkill.get(skill.id) ?? []).map((field) => ({ id: field.id, fieldKey: field.field_key, label: field.label, fieldType: field.field_type, required: field.is_required, sortOrder: field.sort_order, validation: field.validation })),
      knowledge: (scopesBySkill.get(skill.id) ?? []).map((scope) => ({ sourceId: scope.source_id, required: scope.is_required })),
      tools: (toolsBySkill.get(skill.id) ?? []).map((mapping) => ({ toolId: mapping.tool_id, required: mapping.is_required, mutation: mapping.is_mutation, requiresConfirmation: mapping.requires_confirmation })),
      packageRevisionId: packageBySkill.get(skill.id) ?? null,
    }));
  const draft = agentDraftSchema.parse(savedSkills.length ? {
    ...identity,
    skills: savedSkills,
    agentKnowledge,
    scenarios: scenariosResult.data.map((scenario) => ({ id: scenario.id, name: scenario.name, input: scenario.input, required: scenario.is_required, assertions: scenario.assertions })),
  } : createInitialAgentDraft(identity));

  return {
    agents: agentsResult.data.map((agent) => ({ id: agent.id, name: agent.name, status: agent.status, updatedAt: agent.updated_at })),
    draft,
    sources: sourcesResult.data.map((source) => ({ id: source.id, title: source.title, status: source.status })),
    tools: toolsResult.data.map((tool) => ({ id: tool.id, name: tool.name, connectionName: tool.mcp_connections.name, active: tool.is_active })),
  };
}

export async function saveAgentDraft(input: SaveInput): Promise<{ lockVersion: number }> {
  const port: AgentDraftSavePort = {
    async saveDraft(parsed) {
      const { data, error } = await createAdminSupabase().rpc("save_agent_draft", {
        actor_id: parsed.actorId,
        target_institution_id: parsed.institutionId,
        expected_lock_version: parsed.expectedLockVersion,
        draft: parsed.draft as unknown as Json,
      }).retry(false);
      if (error) throw error;
      if (typeof data !== "number") throw new Error("Versi draf tidak dikembalikan.");
      return data;
    },
  };
  return createAgentDraftSaveService(port).save(input.draft, input.expectedLockVersion, input.actorId, input.institutionId);
}
