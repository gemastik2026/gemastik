import "server-only";

import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";
import { agentVersionSnapshotSchema } from "@/lib/agents/version-schema";
import type { OperationAccessPolicy } from "@/lib/runtime/access-policy";
import type { OperationDocumentPolicy, SkillFieldDraft } from "@/lib/agents/types";
import type { McpConnectionSecret } from "@/lib/mcp/types";

import { z } from "zod";

type AgentVersionSnapshot = z.infer<typeof agentVersionSnapshotSchema>;

export type PublishedGovAgent = {
  institutionId: string;
  agentId: string;
  versionId: string;
  name: string;
  instructions: string;
  fallbackMessage: string;
  accessPolicies: OperationAccessPolicy[];
  documentPolicies: OperationDocumentPolicy[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    instructions: string;
    fields: SkillFieldDraft[];
    sourceScopes: Array<{ sourceId: string; revisionId: string; documentKey: string }>;
    tools: Array<{
      id: string;
      name: string;
      mutation: boolean;
      requiresConfirmation: boolean;
      connection: McpConnectionSecret;
    }>;
  }>;
};

function adminClient() {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function resolveInstitution(slug: string): Promise<string> {
  const supabase = adminClient();
  const { data, error } = await supabase
    .from("institutions")
    .select("id")
    .eq("slug", slug)
    .eq("status", "active")
    .single();
  if (error || !data) throw new Error(`Active institution not found for slug: ${slug}`);
  return data.id;
}

async function resolveAgent(institutionId: string, name: string): Promise<string> {
  const supabase = adminClient();
  const { data, error } = await supabase
    .from("agents")
    .select("id")
    .eq("name", name)
    .eq("institution_id", institutionId)
    .eq("status", "published")
    .single();
  if (error || !data) throw new Error(`Published agent not found: ${name}`);
  return data.id;
}

async function resolvePublishedVersion(institutionId: string, agentId: string): Promise<{ versionId: string; snapshot: unknown }> {
  const supabase = adminClient();
  const { data, error } = await supabase
    .from("agent_versions")
    .select("id, snapshot")
    .eq("agent_id", agentId)
    .eq("institution_id", institutionId)
    .order("published_at", { ascending: false })
    .limit(1)
    .single();
  if (error || !data) throw new Error("No published version found");
  return { versionId: data.id, snapshot: data.snapshot };
}

async function loadActiveSourceScopes(
  institutionId: string,
  agentId: string,
  sourceIds: string[],
): Promise<Map<string, { sourceId: string; revisionId: string; documentKey: string }>> {
  if (sourceIds.length === 0) return new Map();
  const supabase = adminClient();

  const { data: sources } = await supabase
    .from("knowledge_sources")
    .select("id, active_revision_id, serving_state")
    .eq("institution_id", institutionId)
    .in("id", sourceIds)
    .eq("is_active", true);

  if (!sources || sources.length === 0) return new Map();

  const activeSourceIds = sources
    .filter((s) => s.active_revision_id && ["serving", "pending_deactivation"].includes(s.serving_state ?? ""))
    .map((s) => s.id);

  if (activeSourceIds.length === 0) return new Map();

  const { data: mappings } = await supabase
    .from("lightrag_document_mappings")
    .select("source_id, revision_id, document_key, state")
    .eq("institution_id", institutionId)
    .eq("agent_id", agentId)
    .in("source_id", activeSourceIds)
    .eq("state", "serving");

  const sourceByActiveRevision = new Map(sources.map((s) => [s.active_revision_id, s]));
  const result = new Map<string, { sourceId: string; revisionId: string; documentKey: string }>();

  if (mappings) {
    for (const mapping of mappings) {
      const source = sourceByActiveRevision.get(mapping.revision_id);
      if (source && source.id === mapping.source_id) {
        if (!result.has(mapping.source_id)) {
          result.set(mapping.source_id, {
            sourceId: mapping.source_id,
            revisionId: mapping.revision_id,
            documentKey: mapping.document_key,
          });
        }
      }
    }
  }

  return result;
}

async function loadActiveTools(
  institutionId: string,
  toolIds: string[],
): Promise<Map<string, { id: string; name: string; connection: McpConnectionSecret }>> {
  if (toolIds.length === 0) return new Map();
  const supabase = adminClient();

  const { data: tools } = await supabase
    .from("mcp_tools")
    .select("id, name, connection_id")
    .eq("institution_id", institutionId)
    .in("id", toolIds)
    .eq("is_active", true);

  if (!tools || tools.length === 0) return new Map();

  const connectionIds = [...new Set(tools.map((t) => t.connection_id))];

  const { data: connections } = await supabase
    .from("mcp_connections")
    .select("id, institution_id, endpoint, reference_adapter, auth_type, encrypted_credential, credential_iv, credential_tag")
    .eq("institution_id", institutionId)
    .in("id", connectionIds);

  const connectionMap = new Map<string, McpConnectionSecret>();
  if (connections) {
    for (const c of connections) {
      connectionMap.set(c.id, {
        id: c.id,
        institutionId: c.institution_id,
        endpoint: c.endpoint,
        referenceAdapter: c.reference_adapter,
        authType: c.auth_type as "none" | "bearer_token",
        encryptedCredential: c.encrypted_credential ? Buffer.from(c.encrypted_credential, "hex") : null,
        credentialIv: c.credential_iv ? Buffer.from(c.credential_iv, "hex") : null,
        credentialTag: c.credential_tag ? Buffer.from(c.credential_tag, "hex") : null,
      });
    }
  }

  const result = new Map<string, { id: string; name: string; connection: McpConnectionSecret }>();
  for (const tool of tools) {
    const conn = connectionMap.get(tool.connection_id);
    if (conn) {
      result.set(tool.id, { id: tool.id, name: tool.name, connection: conn });
    }
  }
  return result;
}

export async function loadPublishedGovAgentVersion(input: {
  institutionId: string;
  agentId: string;
  versionId: string;
}): Promise<PublishedGovAgent> {
  const { institutionId, agentId, versionId } = input;
  const supabase = adminClient();

  const { data: versionRow, error } = await supabase
    .from("agent_versions")
    .select("id, snapshot")
    .eq("id", versionId)
    .eq("agent_id", agentId)
    .eq("institution_id", institutionId)
    .single();

  if (error || !versionRow) throw new Error("Agent version not found");

  const parsed = agentVersionSnapshotSchema.parse(versionRow.snapshot);

  const allSourceIds = [
    ...parsed.agentKnowledge.map((k) => k.sourceId),
    ...parsed.skills.flatMap((s) => s.knowledge.map((k) => k.sourceId)),
  ];
  const uniqueSourceIds = [...new Set(allSourceIds)];

  const allToolIds = parsed.skills.flatMap((s) => s.tools.map((t) => t.toolId));
  const uniqueToolIds = [...new Set(allToolIds)];

  const [sourceScopeMap, activeToolMap] = await Promise.all([
    loadActiveSourceScopes(institutionId, agentId, uniqueSourceIds),
    loadActiveTools(institutionId, uniqueToolIds),
  ]);

  const accessPolicies: OperationAccessPolicy[] = "runtime" in parsed && parsed.runtime
    ? (parsed.runtime as { accessPolicies: OperationAccessPolicy[] }).accessPolicies
    : [];

  const documentPolicies: OperationDocumentPolicy[] = "runtime" in parsed && parsed.runtime && "documentPolicies" in (parsed.runtime as Record<string, unknown>)
    ? (parsed.runtime as { documentPolicies: OperationDocumentPolicy[] }).documentPolicies
    : [];

  return {
    institutionId,
    agentId,
    versionId,
    name: parsed.name,
    instructions: parsed.instructions,
    fallbackMessage: parsed.fallbackMessage,
    accessPolicies,
    documentPolicies,
    skills: parsed.skills
      .filter((s) => s.active)
      .map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        fields: skill.fields as SkillFieldDraft[],
        sourceScopes: skill.knowledge
          .map((k) => sourceScopeMap.get(k.sourceId))
          .filter((s): s is NonNullable<typeof s> => s !== undefined),
        tools: skill.tools
          .map((t) => {
            const resolved = activeToolMap.get(t.toolId);
            return resolved
              ? { id: resolved.id, name: resolved.name, mutation: t.mutation, requiresConfirmation: t.requiresConfirmation, connection: resolved.connection }
              : null;
          })
          .filter((t): t is NonNullable<typeof t> => t !== null),
      })),
  };
}

export async function loadPublishedGovAgent(): Promise<PublishedGovAgent> {
  const env = serverEnv();
  const institutionId = await resolveInstitution(env.GOV_AGENT_INSTITUTION_SLUG);
  const agentId = await resolveAgent(institutionId, env.GOV_AGENT_AGENT_NAME);
  const { versionId, snapshot } = await resolvePublishedVersion(institutionId, agentId);

  const parsed = agentVersionSnapshotSchema.parse(snapshot);

  const allSourceIds = [
    ...parsed.agentKnowledge.map((k) => k.sourceId),
    ...parsed.skills.flatMap((s) => s.knowledge.map((k) => k.sourceId)),
  ];
  const uniqueSourceIds = [...new Set(allSourceIds)];

  const allToolIds = parsed.skills.flatMap((s) => s.tools.map((t) => t.toolId));
  const uniqueToolIds = [...new Set(allToolIds)];

  const [sourceScopeMap, activeToolMap] = await Promise.all([
    loadActiveSourceScopes(institutionId, agentId, uniqueSourceIds),
    loadActiveTools(institutionId, uniqueToolIds),
  ]);

  const accessPolicies: OperationAccessPolicy[] = "runtime" in parsed && parsed.runtime
    ? (parsed.runtime as { accessPolicies: OperationAccessPolicy[] }).accessPolicies
    : [];

  const documentPolicies: OperationDocumentPolicy[] = "runtime" in parsed && parsed.runtime && "documentPolicies" in (parsed.runtime as Record<string, unknown>)
    ? (parsed.runtime as { documentPolicies: OperationDocumentPolicy[] }).documentPolicies
    : [];

  return {
    institutionId,
    agentId,
    versionId,
    name: parsed.name,
    instructions: parsed.instructions,
    fallbackMessage: parsed.fallbackMessage,
    accessPolicies,
    documentPolicies,
    skills: parsed.skills
      .filter((s) => s.active)
      .map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        fields: skill.fields as SkillFieldDraft[],
        sourceScopes: skill.knowledge
          .map((k) => sourceScopeMap.get(k.sourceId))
          .filter((s): s is NonNullable<typeof s> => s !== undefined),
        tools: skill.tools
          .map((t) => {
            const resolved = activeToolMap.get(t.toolId);
            return resolved
              ? { id: resolved.id, name: resolved.name, mutation: t.mutation, requiresConfirmation: t.requiresConfirmation, connection: resolved.connection }
              : null;
          })
          .filter((t): t is NonNullable<typeof t> => t !== null),
      })),
  };
}
