import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { credentialKeyFromEnv, encryptCredential, fromPostgresBytea, toPostgresBytea } from "./crypto";
import { mcpEndpointOptions, validateMcpEndpoint } from "./endpoint-policy";
import { callMcpTool, checkMcpConnection, discoverTools } from "./gateway";
import { authorizeToolCall, validateToolArguments } from "./policy";
import { sanitizeTrace } from "./sanitize";
import type { McpCallResult, McpConnectionSecret, McpHealth } from "./types";

const uuid = z.uuid();
const bearerCredential = z.string().trim().min(32);
const toolMappingSchema = z.object({
  skillId: uuid,
  toolId: uuid,
  isRequired: z.boolean(),
  isMutation: z.boolean(),
  requiresConfirmation: z.boolean(),
}).superRefine((mapping, context) => {
  if (mapping.isMutation && !mapping.requiresConfirmation) {
    context.addIssue({ code: "custom", message: "Tool mutasi wajib memerlukan konfirmasi." });
  }
});
const toolMappingSaveSchema = z.object({
  institutionId: uuid,
  connectionId: uuid,
  mappings: z.array(toolMappingSchema).max(1000).superRefine((mappings, context) => {
    const pairs = new Set<string>();
    mappings.forEach((mapping, index) => {
      const pair = `${mapping.skillId}:${mapping.toolId}`;
      if (pairs.has(pair)) context.addIssue({ code: "custom", path: [index], message: "Pemetaan tool yang sama tidak boleh duplikat." });
      pairs.add(pair);
    });
  }),
});
const activeVersionSnapshot = z.object({
  skills: z.array(z.object({
    id: uuid,
    active: z.boolean(),
    tools: z.array(z.object({ toolId: uuid, mutation: z.boolean(), requiresConfirmation: z.boolean() })),
  })),
});
const asBuffer = (value: string | null) => value ? fromPostgresBytea(value) : null;
async function assertAdmin(actorId: string, institutionId: string) {
  uuid.parse(actorId); uuid.parse(institutionId);
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("institution_members").select("user_id,status,role,institutions!inner(status),profiles!inner(disabled_at)").eq("user_id", actorId).eq("institution_id", institutionId).eq("status", "active").eq("role", "institution_admin").maybeSingle();
  if (error || !data || data.institutions.status !== "active" || data.profiles.disabled_at !== null) throw new Error("Akses instansi tidak valid.");
  return supabase;
}
function secret(row: { id: string; institution_id: string; endpoint: string; reference_adapter: boolean; auth_type: "none" | "bearer_token"; encrypted_credential: string | null; credential_iv: string | null; credential_tag: string | null }): McpConnectionSecret {
  return { id: row.id, institutionId: row.institution_id, endpoint: row.endpoint, referenceAdapter: row.reference_adapter, authType: row.auth_type, encryptedCredential: asBuffer(row.encrypted_credential), credentialIv: asBuffer(row.credential_iv), credentialTag: asBuffer(row.credential_tag) };
}
async function loadConnection(institutionId: string, connectionId: string) {
  uuid.parse(connectionId);
  const supabase = createAdminSupabase();
  const { data, error } = await supabase.from("mcp_connections").select("id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status").eq("id", connectionId).eq("institution_id", institutionId).maybeSingle();
  if (error || !data) throw new Error("Koneksi MCP tidak ditemukan.");
  return { supabase, row: data, connection: secret(data) };
}

export type McpConnectionListItem = {
  id: string;
  name: string;
  endpoint: string;
  authType: "none" | "bearer_token";
  status: "unknown" | "healthy" | "unhealthy";
  discoveryRevision: number;
  lastCheckedAt: string | null;
};

export type McpConnectionDetail = {
  connection: McpConnectionListItem & {
    referenceAdapter: boolean;
    credentialStored: boolean;
    healthMetadata: unknown;
  };
  tools: Array<{
    id: string;
    name: string;
    description: string;
    inputSchema: unknown;
    capabilityMetadata: unknown;
    discoveryRevision: number;
    active: boolean;
  }>;
  skills: Array<{ id: string; name: string; agentName: string; active: boolean }>;
  mappings: Array<{
    skillId: string;
    toolId: string;
    isRequired: boolean;
    isMutation: boolean;
    requiresConfirmation: boolean;
  }>;
};

export async function getMcpConnections(institutionId: string): Promise<McpConnectionListItem[]> {
  const targetInstitutionId = uuid.parse(institutionId);
  const { data, error } = await createAdminSupabase()
    .from("mcp_connections")
    .select("id,name,endpoint,auth_type,status,discovery_revision,last_checked_at")
    .eq("institution_id", targetInstitutionId)
    .order("name");
  if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  return data.map((connection) => ({
    id: connection.id,
    name: connection.name,
    endpoint: connection.endpoint,
    authType: connection.auth_type,
    status: connection.status,
    discoveryRevision: connection.discovery_revision,
    lastCheckedAt: connection.last_checked_at,
  }));
}

export async function getMcpConnectionDetail(institutionId: string, connectionId: string): Promise<McpConnectionDetail | null> {
  const targetInstitutionId = uuid.parse(institutionId);
  const targetConnectionId = uuid.parse(connectionId);
  const supabase = createAdminSupabase();
  const connectionPromise = supabase
    .from("mcp_connections")
    .select("id,name,endpoint,reference_adapter,auth_type,encrypted_credential,status,health_metadata,discovery_revision,last_checked_at")
    .eq("id", targetConnectionId)
    .eq("institution_id", targetInstitutionId)
    .maybeSingle();
  const toolsPromise = supabase
    .from("mcp_tools")
    .select("id,name,description,input_schema,capability_metadata,discovery_revision,is_active")
    .eq("connection_id", targetConnectionId)
    .eq("institution_id", targetInstitutionId)
    .eq("is_active", true)
    .order("name");
  const skillsPromise = supabase
    .from("skills")
    .select("id,name,is_active,agents!inner(name)")
    .eq("institution_id", targetInstitutionId)
    .order("name");
  const mappingsPromise = supabase
    .from("skill_mcp_tools")
    .select("skill_id,tool_id,is_required,is_mutation,requires_confirmation,mcp_tools!inner(connection_id)")
    .eq("institution_id", targetInstitutionId)
    .eq("mcp_tools.connection_id", targetConnectionId)
    .eq("mcp_tools.is_active", true)
    .order("created_at");
  const [connectionResult, toolsResult, skillsResult, mappingsResult] = await Promise.all([
    connectionPromise,
    toolsPromise,
    skillsPromise,
    mappingsPromise,
  ]);
  if (connectionResult.error || toolsResult.error || skillsResult.error || mappingsResult.error) {
    throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  }
  if (!connectionResult.data) return null;
  const connection = connectionResult.data;
  return {
    connection: {
      id: connection.id,
      name: connection.name,
      endpoint: connection.endpoint,
      referenceAdapter: connection.reference_adapter,
      authType: connection.auth_type,
      credentialStored: connection.encrypted_credential !== null,
      status: connection.status,
      healthMetadata: connection.health_metadata,
      discoveryRevision: connection.discovery_revision,
      lastCheckedAt: connection.last_checked_at,
    },
    tools: toolsResult.data.map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
      capabilityMetadata: tool.capability_metadata,
      discoveryRevision: tool.discovery_revision,
      active: tool.is_active,
    })),
    skills: skillsResult.data.map((skill) => ({ id: skill.id, name: skill.name, agentName: skill.agents.name, active: skill.is_active })),
    mappings: mappingsResult.data.map((mapping) => ({
      skillId: mapping.skill_id,
      toolId: mapping.tool_id,
      isRequired: mapping.is_required,
      isMutation: mapping.is_mutation,
      requiresConfirmation: mapping.requires_confirmation,
    })),
  };
}

export type McpToolMapping = z.infer<typeof toolMappingSchema>;
export type McpToolMappingSavePort = {
  findSkillIds: (institutionId: string, skillIds: string[]) => Promise<string[]>;
  findToolIds: (institutionId: string, connectionId: string, toolIds: string[]) => Promise<string[]>;
  replaceMappings: (institutionId: string, connectionId: string, mappings: McpToolMapping[]) => Promise<void>;
};

export function createMcpToolMappingService(port: McpToolMappingSavePort) {
  return {
    async save(input: { institutionId: string; connectionId: string; mappings: McpToolMapping[] }) {
      const parsed = toolMappingSaveSchema.parse(input);
      const skillIds = [...new Set(parsed.mappings.map((mapping) => mapping.skillId))];
      const toolIds = [...new Set(parsed.mappings.map((mapping) => mapping.toolId))];
      const [ownedSkillIds, ownedToolIds] = await Promise.all([
        port.findSkillIds(parsed.institutionId, skillIds),
        port.findToolIds(parsed.institutionId, parsed.connectionId, toolIds),
      ]);
      const ownedSkills = new Set(ownedSkillIds);
      const ownedTools = new Set(ownedToolIds);
      if (skillIds.some((id) => !ownedSkills.has(id)) || toolIds.some((id) => !ownedTools.has(id))) {
        throw new Error("Tool atau skill tidak berada dalam instansi yang diizinkan.");
      }
      await port.replaceMappings(parsed.institutionId, parsed.connectionId, parsed.mappings);
    },
  };
}

export async function saveToolMappings(input: { actorId: string; institutionId: string; connectionId: string; mappings: McpToolMapping[] }): Promise<void> {
  const supabase = await assertAdmin(input.actorId, input.institutionId);
  await loadConnection(input.institutionId, input.connectionId);
  const service = createMcpToolMappingService({
    async findSkillIds(institutionId, skillIds) {
      if (!skillIds.length) return [];
      const { data, error } = await supabase.from("skills").select("id").eq("institution_id", institutionId).in("id", skillIds);
      if (error) throw new Error("Skill MCP tidak dapat divalidasi.");
      return data.map((skill) => skill.id);
    },
    async findToolIds(institutionId, connectionId, toolIds) {
      if (!toolIds.length) return [];
      const { data, error } = await supabase.from("mcp_tools").select("id").eq("institution_id", institutionId).eq("connection_id", connectionId).eq("is_active", true).in("id", toolIds);
      if (error) throw new Error("Tool MCP tidak dapat divalidasi.");
      return data.map((tool) => tool.id);
    },
    async replaceMappings(institutionId, connectionId, mappings) {
      const { error } = await supabase.rpc("replace_mcp_tool_mappings", {
        actor_id: input.actorId,
        target_institution_id: institutionId,
        connection_id: connectionId,
        mappings,
      });
      if (error) throw new Error("Pemetaan MCP tidak dapat disimpan.");
    },
  });
  await service.save(input);
}

export async function saveConnection(input: { actorId: string; institutionId: string; name: string; endpoint: string; authType: "none" | "bearer_token"; bearerToken?: string; referenceAdapter: boolean; id?: string }): Promise<{ id: string }> {
  const supabase = await assertAdmin(input.actorId, input.institutionId);
  const endpoint = await validateMcpEndpoint(input.endpoint, mcpEndpointOptions(input.referenceAdapter));
  const common = { institution_id: input.institutionId, name: input.name.trim(), endpoint: endpoint.toString(), reference_adapter: input.referenceAdapter, auth_type: input.authType, updated_at: new Date().toISOString() };
  let credentials: Record<string, string | null> = {};
  if (input.authType === "none") credentials = { encrypted_credential: null, credential_iv: null, credential_tag: null };
  else if (input.bearerToken?.trim()) {
    bearerCredential.parse(input.bearerToken);
    const encrypted = encryptCredential(input.bearerToken.trim(), credentialKeyFromEnv());
    credentials = { encrypted_credential: toPostgresBytea(encrypted.ciphertext), credential_iv: toPostgresBytea(encrypted.iv), credential_tag: toPostgresBytea(encrypted.tag) };
  }
  if (input.id) {
    const connectionId = uuid.parse(input.id);
    const { data, error } = await supabase.rpc("update_mcp_connection", {
      actor_id: input.actorId,
      target_institution_id: input.institutionId,
      connection_id: connectionId,
      new_name: common.name,
      new_endpoint: common.endpoint,
      new_reference_adapter: common.reference_adapter,
      new_auth_type: common.auth_type,
      replace_credential: input.authType === "none" || Boolean(input.bearerToken?.trim()),
      new_encrypted_credential: credentials.encrypted_credential ?? "\\x",
      new_credential_iv: credentials.credential_iv ?? "\\x",
      new_credential_tag: credentials.credential_tag ?? "\\x",
    });
    if (error || !data) throw new Error(error?.message ?? "Koneksi MCP tidak ditemukan.");
    return { id: data };
  }
  if (input.authType === "bearer_token" && !input.bearerToken?.trim()) throw new Error("Bearer token diperlukan.");
  const { data, error } = await supabase.from("mcp_connections").insert({ ...common, ...credentials, created_by: input.actorId }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id };
}

export async function checkConnection(input: { actorId: string; institutionId: string; connectionId: string }): Promise<McpHealth> {
  await assertAdmin(input.actorId, input.institutionId);
  const { supabase, row, connection } = await loadConnection(input.institutionId, input.connectionId);
  const health = await checkMcpConnection(connection);
  const { error } = await supabase.from("mcp_connections").update({ status: health.status, health_metadata: sanitizeTrace(health.metadata), last_checked_at: health.checkedAt, updated_at: health.checkedAt }).eq("id", row.id).eq("institution_id", input.institutionId);
  if (error) throw new Error(error.message);
  return health;
}

export async function discoverConnectionTools(input: { actorId: string; institutionId: string; connectionId: string }): Promise<{ revision: number; toolCount: number }> {
  await assertAdmin(input.actorId, input.institutionId);
  const { supabase, row, connection } = await loadConnection(input.institutionId, input.connectionId);
  if (row.status !== "healthy") throw new Error("Discovery requires a healthy connection.");
  const tools = await discoverTools(connection);
  const { data, error } = await supabase.rpc("replace_mcp_discovery", {
    actor_id: input.actorId,
    target_institution_id: input.institutionId,
    connection_id: input.connectionId,
    tools: tools as unknown as Json,
    health: sanitizeTrace({ toolCount: tools.length, transport: "streamable-http" }) as Json,
  });
  if (error || data === null) throw new Error(error?.message ?? "Discovery MCP tidak dapat disimpan.");
  return { revision: data, toolCount: tools.length };
}

async function executeMapped(input: { institutionId: string; skillId: string; toolId?: string; toolName?: string; value: unknown; confirmed: boolean; idempotencyKey?: string; agentId?: string; injectIdempotencyArgument?: boolean; allowReferenceAdapterReplay?: boolean }): Promise<McpCallResult> {
  uuid.parse(input.institutionId); uuid.parse(input.skillId); if (input.toolId) uuid.parse(input.toolId); if (input.agentId) uuid.parse(input.agentId);
  const supabase = createAdminSupabase();
  if (input.agentId) {
    const { data: agent, error: agentError } = await supabase.from("agents").select("id,status,active_version_id").eq("id", input.agentId).eq("institution_id", input.institutionId).maybeSingle();
    if (agentError || !agent || agent.status !== "published" || !agent.active_version_id) throw new Error("AGENT_VERSION_NOT_ACTIVE");
    const { data: version, error: versionError } = await supabase.from("agent_versions").select("snapshot").eq("id", agent.active_version_id).eq("agent_id", input.agentId).eq("institution_id", input.institutionId).maybeSingle();
    const snapshot = version && !versionError ? activeVersionSnapshot.safeParse(version.snapshot) : undefined;
    const skill = snapshot?.success ? snapshot.data.skills.find((candidate) => candidate.id === input.skillId) : undefined;
    const mappedToolIds = skill?.tools.map((mapping) => mapping.toolId) ?? [];
    if (!skill || mappedToolIds.length === 0 || (input.toolId && !mappedToolIds.includes(input.toolId))) {
      authorizeToolCall({ mapped: false, active: false, schemaValid: false, mutation: false, confirmed: false });
    }
    const toolQuery = supabase.from("mcp_tools").select("id,name,input_schema,is_active,institution_id,connection_id,mcp_connections!inner(id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)").eq("institution_id", input.institutionId).in("id", mappedToolIds);
    const scopedTool = input.toolId ? toolQuery.eq("id", input.toolId) : toolQuery.eq("name", input.toolName ?? "");
    const { data: tool, error: toolError } = await scopedTool.maybeSingle();
    const mapping = tool && skill?.tools.find((candidate) => candidate.toolId === tool.id);
    if (toolError || !tool || !mapping) {
      authorizeToolCall({ mapped: false, active: false, schemaValid: false, mutation: false, confirmed: false });
    }
    const argumentsValid = validateToolArguments(tool!.input_schema as object, input.value);
    authorizeToolCall({ mapped: true, active: tool!.is_active && skill!.active, schemaValid: argumentsValid.valid, mutation: mapping!.mutation, confirmed: mapping!.requiresConfirmation ? input.confirmed : true, idempotencyKey: input.idempotencyKey });
    const connection = secret(tool!.mcp_connections);
    if (mapping!.mutation) {
      const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: boolean | null; error: { message: string } | null }>;
      const { data: claimed, error: claimError } = await rpc("claim_mcp_mutation_idempotency", { target_institution_id: input.institutionId, target_tool_id: tool!.id, idempotency_key: input.idempotencyKey });
      if (claimError || !claimed) throw new Error(claimError?.message ?? "IDEMPOTENCY_KEY_REUSED");
    }
    return callMcpTool(connection, tool!.name, input.value, mapping!.mutation, input.idempotencyKey);
  }
  const mappingQuery = supabase.from("skill_mcp_tools").select("is_mutation,requires_confirmation,skills!inner(id,agent_id,institution_id,is_active),mcp_tools!inner(id,name,input_schema,is_active,institution_id,connection_id,mcp_connections!inner(id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag))").eq("skill_id", input.skillId).eq("institution_id", input.institutionId);
  const scoped = input.toolId ? mappingQuery.eq("tool_id", input.toolId) : mappingQuery.eq("mcp_tools.name", input.toolName ?? "");
  const { data, error } = await scoped.maybeSingle();
  if (error || !data || (input.agentId && data.skills.agent_id !== input.agentId)) { authorizeToolCall({ mapped: false, active: false, schemaValid: false, mutation: false, confirmed: false }); }
  const tool = data!.mcp_tools;
  const schema = tool.input_schema as object;
  const schemaProperties = "properties" in schema ? (schema as { properties?: Record<string, unknown> }).properties : undefined;
  const callValue = data!.is_mutation && input.injectIdempotencyArgument && input.idempotencyKey && schemaProperties?.idempotencyKey && input.value && typeof input.value === "object" && !Array.isArray(input.value)
    ? { ...(input.value as Record<string, unknown>), idempotencyKey: input.idempotencyKey }
    : input.value;
  const argumentsValid = validateToolArguments(schema, callValue);
  authorizeToolCall({ mapped: true, active: tool.is_active && data!.skills.is_active, schemaValid: argumentsValid.valid, mutation: data!.is_mutation, confirmed: data!.requires_confirmation ? input.confirmed : true, idempotencyKey: input.idempotencyKey });
  const connection = secret(tool.mcp_connections);
  if (data!.is_mutation) {
    const rpc = supabase.rpc.bind(supabase) as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: boolean | null; error: { message: string } | null }>;
    const { data: claimed, error: claimError } = await rpc("claim_mcp_mutation_idempotency", { target_institution_id: input.institutionId, target_tool_id: tool.id, idempotency_key: input.idempotencyKey });
    if (claimError || (!claimed && !(input.allowReferenceAdapterReplay && connection.referenceAdapter))) throw new Error(claimError?.message ?? "IDEMPOTENCY_KEY_REUSED");
  }
  return callMcpTool(connection, tool.name, callValue, data!.is_mutation, input.idempotencyKey);
}

export async function testTool(input: { actorId: string; institutionId: string; skillId: string; toolId: string; input: unknown; confirmed: boolean; idempotencyKey?: string }): Promise<McpCallResult> {
  await assertAdmin(input.actorId, input.institutionId);
  return executeMapped({ institutionId: input.institutionId, skillId: input.skillId, toolId: input.toolId, value: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey, injectIdempotencyArgument: true, allowReferenceAdapterReplay: true });
}
export async function callMappedTool(input: { institutionId: string; agentId: string; skillId: string; toolName: string; input: unknown; confirmed: boolean; idempotencyKey?: string }): Promise<McpCallResult> {
  return executeMapped({ institutionId: input.institutionId, agentId: input.agentId, skillId: input.skillId, toolName: input.toolName, value: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey });
}

export type PpidAdapterSyncPorts = {
  findExisting(institutionId: string): Promise<{ id: string } | null>;
  saveConnection(input: Parameters<typeof saveConnection>[0]): Promise<{ id: string }>;
  checkConnection(input: Parameters<typeof checkConnection>[0]): Promise<McpHealth>;
  discoverConnectionTools(input: Parameters<typeof discoverConnectionTools>[0]): Promise<{ revision: number; toolCount: number }>;
  loadActiveTools(institutionId: string, connectionId: string): Promise<Array<{ id: string; name: string }>>;
};

export function createProductionPpidAdapterSyncPorts(
  supabase: ReturnType<typeof createAdminSupabase>,
): PpidAdapterSyncPorts {
  return {
    async findExisting(institutionId) {
      const { data } = await supabase
        .from("mcp_connections")
        .select("id")
        .eq("institution_id", institutionId)
        .eq("name", "PPID Adapter")
        .maybeSingle();
      return data;
    },
    async saveConnection(input) {
      return saveConnection(input);
    },
    async checkConnection(input) {
      return checkConnection(input);
    },
    async discoverConnectionTools(input) {
      return discoverConnectionTools(input);
    },
    async loadActiveTools(institutionId, connectionId) {
      const { data } = await supabase
        .from("mcp_tools")
        .select("id, name")
        .eq("institution_id", institutionId)
        .eq("connection_id", connectionId)
        .eq("is_active", true);
      return data ?? [];
    },
  };
}

export async function syncPpidAdapterConnection(
  input: {
    actorId: string;
    institutionId: string;
    endpoint: string;
    bearerToken: string;
  },
  ports: PpidAdapterSyncPorts,
): Promise<{ connectionId: string; revision: number; toolsByName: Record<string, string> }> {
  bearerCredential.parse(input.bearerToken);

  const existing = await ports.findExisting(input.institutionId);

  const saveInput: Parameters<typeof saveConnection>[0] = {
    actorId: input.actorId,
    institutionId: input.institutionId,
    name: "PPID Adapter",
    endpoint: input.endpoint,
    authType: "bearer_token",
    bearerToken: input.bearerToken,
    referenceAdapter: false,
  };
  if (existing) saveInput.id = existing.id;

  const { id: connectionId } = await ports.saveConnection(saveInput);

  const health = await ports.checkConnection({ actorId: input.actorId, institutionId: input.institutionId, connectionId });
  if (health.status !== "healthy") throw new Error("PPID Adapter health check failed");

  const discovery = await ports.discoverConnectionTools({ actorId: input.actorId, institutionId: input.institutionId, connectionId });
  if (discovery.toolCount !== 7) throw new Error(`PPID Adapter discovery returned ${discovery.toolCount} tools, expected 7`);

  const activeTools = await ports.loadActiveTools(input.institutionId, connectionId);
  const seen = new Set<string>();
  const toolsByName: Record<string, string> = {};
  for (const tool of activeTools) {
    if (seen.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
    toolsByName[tool.name] = tool.id;
  }

  return { connectionId, revision: discovery.revision, toolsByName };
}

export async function claimEvaluationMutationIdempotency(
  institutionId: string,
  toolId: string,
  idempotencyKey: string,
): Promise<boolean> {
  uuid.parse(institutionId);
  uuid.parse(toolId);
  uuid.parse(idempotencyKey);
  const supabase = createAdminSupabase();
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: boolean | null; error: { message: string } | null }>;
  const { data, error } = await rpc("claim_mcp_mutation_idempotency", {
    target_institution_id: institutionId,
    target_tool_id: toolId,
    idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(error.message);
  return data === true;
}
