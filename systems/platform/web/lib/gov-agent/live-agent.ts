import "server-only";

import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";
import type { OperationAccessPolicy } from "@/lib/runtime/access-policy";
import type { OperationDocumentPolicy } from "@/lib/agents/types";

export type LiveGovAgent = {
  institutionId: string;
  agentId: string;
  agentLockVersion: number;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  accessPolicies: OperationAccessPolicy[];
  documentPolicies: OperationDocumentPolicy[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    instructions: string;
    fields: Array<{
      id: string;
      fieldKey: string;
      label: string;
      fieldType: "text" | "textarea" | "email" | "phone" | "date" | "number" | "select" | "boolean";
      required: boolean;
      sortOrder: number;
      validation: { minLength?: number; maxLength?: number; pattern?: string; options?: string[] };
    }>;
    packageRevisionId: string;
  }>;
  knowledge: Array<{
    sourceId: string;
    revisionId: string;
    documentKey: string;
  }>;
  tools: Array<{
    id: string;
    connectionId: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    mutation: boolean;
    requiresConfirmation: boolean;
    accessPolicy: OperationAccessPolicy | null;
    documentPolicies: OperationDocumentPolicy[];
    available: boolean;
    unavailableReason: string | null;
  }>;
};

function adminClient() {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export async function loadLiveGovAgent(
  institutionId: string,
  agentId: string,
): Promise<LiveGovAgent> {
  const supabase = adminClient();

  const agentPromise = supabase
    .from("agents")
    .select("id, name, description, instructions, fallback_message, lock_version")
    .eq("id", agentId)
    .eq("institution_id", institutionId)
    .single();

  const skillsPromise = (supabase as any)
    .from("skills")
    .select("id, name, description, instructions, package_revision_id")
    .eq("agent_id", agentId)
    .eq("institution_id", institutionId)
    .eq("publication_status", "published")
    .is("archived_at", null)
    .order("sort_order", { ascending: true });

  const knowledgePromise = (supabase as any)
    .from("lightrag_document_mappings")
    .select("source_id, revision_id, document_key")
    .eq("agent_id", agentId)
    .eq("institution_id", institutionId)
    .eq("state", "serving");

  const toolsPromise = supabase
    .from("mcp_tools")
    .select("id, connection_id, name, description, input_schema, is_active")
    .eq("institution_id", institutionId)
    .eq("is_active", true);

  const accessPoliciesPromise = (supabase as any)
    .from("mcp_tool_access_policies")
    .select("tool_id, access_policy")
    .eq("institution_id", institutionId);

  const documentPoliciesPromise = (supabase as any)
    .from("mcp_document_policy_mappings")
    .select("tool_id, operation, document_policy")
    .eq("institution_id", institutionId);

  const skillMcpToolsPromise = (supabase as any)
    .from("skill_mcp_tools")
    .select("skill_id, tool_id, is_mutation, requires_confirmation")
    .eq("institution_id", institutionId);

  const skillFieldsPromise = (supabase as any)
    .from("skill_fields")
    .select("id, skill_id, field_key, label, field_type, is_required, sort_order, validation")
    .eq("institution_id", institutionId);

  const [
    agentResult,
    skillsResult,
    knowledgeResult,
    toolsResult,
    accessPoliciesResult,
    documentPoliciesResult,
    skillMcpToolsResult,
    skillFieldsResult,
  ] = await Promise.all([
    agentPromise,
    skillsPromise,
    knowledgePromise,
    toolsPromise,
    accessPoliciesPromise,
    documentPoliciesPromise,
    skillMcpToolsPromise,
    skillFieldsPromise,
  ]);

  if (agentResult.error || !agentResult.data) {
    throw new Error("Agent not found");
  }

  const agent = agentResult.data;
  const skills = skillsResult.data ?? [];
  const knowledgeRows = knowledgeResult.data ?? [];
  const toolRows = toolsResult.data ?? [];
  const accessPolicyRows = accessPoliciesResult.data ?? [];
  const documentPolicyRows = documentPoliciesResult.data ?? [];
  const skillMcpToolRows = skillMcpToolsResult.data ?? [];
  const fieldRows = skillFieldsResult.data ?? [];

  const accessPolicyByTool = new Map<string, OperationAccessPolicy>();
  for (const row of accessPolicyRows) {
    accessPolicyByTool.set(row.tool_id, row.access_policy as OperationAccessPolicy);
  }

  const documentPoliciesByTool = new Map<string, OperationDocumentPolicy[]>();
  for (const row of documentPolicyRows) {
    const existing = documentPoliciesByTool.get(row.tool_id) ?? [];
    existing.push(row.document_policy as OperationDocumentPolicy);
    documentPoliciesByTool.set(row.tool_id, existing);
  }

  const mutationByTool = new Map<string, boolean>();
  const confirmByTool = new Map<string, boolean>();
  for (const row of skillMcpToolRows) {
    if (row.is_mutation) mutationByTool.set(row.tool_id, true);
    if (row.requires_confirmation) confirmByTool.set(row.tool_id, true);
  }

  const fieldsBySkill = new Map<string, LiveGovAgent["skills"][0]["fields"]>();
  for (const row of fieldRows) {
    const existing = fieldsBySkill.get(row.skill_id) ?? [];
    existing.push({
      id: row.id,
      fieldKey: row.field_key,
      label: row.label,
      fieldType: row.field_type,
      required: row.is_required,
      sortOrder: row.sort_order,
      validation: row.validation as Record<string, unknown>,
    });
    fieldsBySkill.set(row.skill_id, existing);
  }

  const tools: LiveGovAgent["tools"] = toolRows.map((t) => ({
    id: t.id,
    connectionId: t.connection_id,
    name: t.name,
    description: t.description,
    inputSchema: t.input_schema as Record<string, unknown>,
    mutation: mutationByTool.get(t.id) ?? false,
    requiresConfirmation: confirmByTool.get(t.id) ?? false,
    accessPolicy: accessPolicyByTool.get(t.id) ?? null,
    documentPolicies: documentPoliciesByTool.get(t.id) ?? [],
    available: t.is_active,
    unavailableReason: t.is_active ? null : "Tool is inactive",
  }));

  return {
    institutionId,
    agentId: agent.id,
    agentLockVersion: agent.lock_version,
    name: agent.name,
    description: agent.description ?? "",
    instructions: agent.instructions ?? "",
    fallbackMessage: agent.fallback_message ?? "",
    accessPolicies: [],
    documentPolicies: [],
    skills: skills.map((s: any) => ({
      id: s.id,
      name: s.name,
      description: s.description ?? "",
      instructions: s.instructions ?? "",
      fields: fieldsBySkill.get(s.id) ?? [],
      packageRevisionId: s.package_revision_id ?? "",
    })),
    knowledge: knowledgeRows.map((k: any) => ({
      sourceId: k.source_id,
      revisionId: k.revision_id,
      documentKey: k.document_key,
    })),
    tools,
  };
}
