import "server-only";

import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { Database } from "@/lib/supabase/database.types";
import type { OperationAccessPolicy } from "@/lib/runtime/access-policy";
import type { OperationDocumentPolicy } from "@/lib/agents/types";
import { decryptCredential, credentialKeyFromEnv, fromPostgresBytea } from "@/lib/mcp/crypto";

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
    ownerScope?: "platform" | "institution";
    institutionId?: string | null;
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
    ownerScope: string;
    institutionId?: string;
    connectionId: string;
    name: string;
    runtimeName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    mutation: boolean;
    requiresConfirmation: boolean;
    accessPolicy: OperationAccessPolicy | null;
    documentPolicies: OperationDocumentPolicy[];
    available: boolean;
    unavailableReason: string | null;
  }>;
  mcpEndpoints: Array<{
    connectionId: string;
    url: string;
    headers: Record<string, string>;
  }>;
};

const DOCUMENT_FORMAT_MIME_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  jpeg: ["image/jpeg"],
  jpg: ["image/jpeg"],
  png: ["image/png"],
  docx: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  txt: ["text/plain"],
};

function discoveredDocumentPolicy(
  operation: string,
  capabilityMetadata: unknown,
): OperationDocumentPolicy | null {
  if (
    !capabilityMetadata
    || typeof capabilityMetadata !== "object"
    || Array.isArray(capabilityMetadata)
  ) return null;
  const metadata = capabilityMetadata as Record<string, unknown>;
  const candidate =
    metadata.attachmentRequirements ?? metadata.documentPolicy;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }

  const documentFields: OperationDocumentPolicy["documentFields"] = [];
  for (const [fieldKey, raw] of Object.entries(candidate as Record<string, unknown>)) {
    if (
      !/^[a-z][a-z0-9_]*$/.test(fieldKey)
      || !raw
      || typeof raw !== "object"
      || Array.isArray(raw)
    ) continue;
    const policy = raw as Record<string, unknown>;
    const maximum =
      typeof policy.maxBytes === "number"
      && Number.isInteger(policy.maxBytes)
      && policy.maxBytes > 0
        ? Math.min(policy.maxBytes, 20 * 1024 * 1024)
        : 20 * 1024 * 1024;
    const allowedMimeTypes = Array.isArray(policy.format)
      ? [...new Set(policy.format.flatMap((format) =>
          typeof format === "string"
            ? DOCUMENT_FORMAT_MIME_TYPES[format.toLowerCase()] ?? []
            : []
        ))]
      : [];
    if (allowedMimeTypes.length === 0) continue;
    const required = policy.required === true;
    documentFields.push({
      fieldKey,
      label: fieldKey.replaceAll("_", " "),
      required,
      minFiles: required ? 1 : 0,
      maxFiles: 1,
      allowedMimeTypes,
      maxBytesPerFile: maximum,
      maxTotalBytes: maximum,
      uploadMode: "direct",
      adapterPolicyRef: null,
    });
  }
  return documentFields.length > 0 ? { operation, documentFields } : null;
}

function adminClient() {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export async function resolveConfiguredLiveGovAgent(): Promise<LiveGovAgent> {
  return loadLiveGovAgent(GLOBAL_AGENT_ID, GLOBAL_AGENT_ID);
}

export async function loadLiveGovAgent(
  _institutionId: string | null,
  _agentId: string,
): Promise<LiveGovAgent> {
  const supabase = adminClient();

  const agentPromise = supabase
    .from("agents")
    .select("id, name, description, instructions, fallback_message, lock_version")
    .eq("id", GLOBAL_AGENT_ID)
    .single();

  const skillsPromise = (supabase as any)
    .from("skills")
    .select("id, owner_scope, institution_id, name, description, instructions, package_revision_id")
    .eq("agent_id", GLOBAL_AGENT_ID)
    .eq("publication_status", "published")
    .is("archived_at", null)
    .is("system_role", null)
    .order("sort_order", { ascending: true });

  const knowledgePromise = (supabase as any)
    .from("lightrag_document_mappings")
    .select("source_id, revision_id, document_key")
    .eq("agent_id", GLOBAL_AGENT_ID)
    .eq("state", "serving");

  const toolsPromise = supabase
    .from("mcp_tools")
    .select("id, connection_id, name, qualified_name, description, input_schema, capability_metadata, is_active, mcp_connections!inner(owner_scope,institution_id,status,endpoint,auth_type,encrypted_credential,credential_iv,credential_tag)")
    .eq("is_active", true)
    .eq("mcp_connections.status", "healthy");

  const accessPoliciesPromise = (supabase as any)
    .from("mcp_tool_access_policies")
    .select("tool_id, access_policy");

  const documentPoliciesPromise = (supabase as any)
    .from("mcp_document_policy_mappings")
    .select("tool_id, operation, document_policy");

  const skillFieldsPromise = (supabase as any)
    .from("skill_fields")
    .select("id, skill_id, field_key, label, field_type, is_required, sort_order, validation");

  const [
    agentResult,
    skillsResult,
    knowledgeResult,
    toolsResult,
    accessPoliciesResult,
    documentPoliciesResult,
    skillFieldsResult,
  ] = await Promise.all([
    agentPromise,
    skillsPromise,
    knowledgePromise,
    toolsPromise,
    accessPoliciesPromise,
    documentPoliciesPromise,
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

  const tools: LiveGovAgent["tools"] = toolRows
    .map((t: any) => {
      const annotations =
        t.capability_metadata &&
        typeof t.capability_metadata === "object" &&
        t.capability_metadata.annotations &&
        typeof t.capability_metadata.annotations === "object"
          ? t.capability_metadata.annotations as Record<string, unknown>
          : {};
      // Unknown effects default to mutation. Only an explicit read-only
      // annotation may run without the confirmation boundary.
      const mutation = annotations.readOnlyHint !== true;
      const connectionHealthy = t.mcp_connections?.status === "healthy";

      const storedDocumentPolicies = documentPoliciesByTool.get(t.id) ?? [];
      const discoveredPolicy = discoveredDocumentPolicy(
        t.qualified_name ?? t.name,
        t.capability_metadata,
      );
      return {
        id: t.id,
        ownerScope: t.mcp_connections.owner_scope,
        institutionId: t.mcp_connections.institution_id,
        connectionId: t.connection_id,
        name: t.name,
        runtimeName: t.qualified_name,
        description: t.description,
        inputSchema: t.input_schema as Record<string, unknown>,
        mutation,
        requiresConfirmation: mutation,
        accessPolicy: accessPolicyByTool.get(t.id) ?? null,
        documentPolicies: storedDocumentPolicies.length > 0
          ? storedDocumentPolicies
          : discoveredPolicy
            ? [discoveredPolicy]
            : [],
        available: t.is_active && connectionHealthy,
        unavailableReason: !t.is_active
          ? "Tool is inactive"
          : connectionHealthy
            ? null
            : "MCP connection is not healthy",
      };
    });

  const endpointByConnection = new Map<string, { url: string; headers: Record<string, string> }>();
  for (const t of toolRows as any[]) {
    const conn = t.mcp_connections;
    if (!conn || endpointByConnection.has(t.connection_id)) continue;
    let headers: Record<string, string> = {};
    if (conn.auth_type === "bearer_token" && conn.encrypted_credential && conn.credential_iv && conn.credential_tag) {
      try {
        const bearer = decryptCredential(
          {
            ciphertext: fromPostgresBytea(conn.encrypted_credential),
            iv: fromPostgresBytea(conn.credential_iv),
            tag: fromPostgresBytea(conn.credential_tag),
          },
          credentialKeyFromEnv(),
        );
        headers = { authorization: `Bearer ${bearer}` };
      } catch {
        // Cannot decrypt; leave headers empty
      }
    }
    endpointByConnection.set(t.connection_id, { url: conn.endpoint, headers });
  }

  return {
    institutionId: GLOBAL_AGENT_ID,
    agentId: agent.id,
    agentLockVersion: agent.lock_version,
    name: agent.name,
    description: agent.description ?? "",
    instructions: agent.instructions ?? "",
    fallbackMessage: agent.fallback_message ?? "",
    accessPolicies: tools.flatMap((tool) =>
      tool.accessPolicy ? [tool.accessPolicy] : []
    ),
    documentPolicies: tools.flatMap((tool) => tool.documentPolicies),
    skills: skills.map((s: any) => ({
        id: s.id,
        ownerScope: s.owner_scope,
        institutionId: s.institution_id,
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
    mcpEndpoints: [...endpointByConnection.entries()].map(([connectionId, ep]) => ({
      connectionId,
      url: ep.url,
      headers: ep.headers,
    })),
  };
}
