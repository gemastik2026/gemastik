import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { credentialKeyFromEnv, encryptCredential, fromPostgresBytea, toPostgresBytea } from "./crypto";
import { mcpEndpointOptions, validateMcpEndpoint } from "./endpoint-policy";
import {
  callMcpTool,
  callMcpToolForServerParsing,
  checkMcpConnection,
  discoverTools,
} from "./gateway";
import { authorizeToolCall, validateToolArguments } from "./policy";
import { sanitizeTrace } from "./sanitize";
import type { McpCallResult, McpConnectionSecret, McpHealth } from "./types";

const uuid = z.uuid();
const bearerCredential = z.string().trim().min(32);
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
  const [connectionResult, toolsResult] = await Promise.all([
    connectionPromise,
    toolsPromise,
  ]);
  if (connectionResult.error || toolsResult.error) {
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
  };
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

async function executeTool(input: { institutionId: string; skillId: string; toolId?: string; toolName?: string; value: unknown; confirmed: boolean; idempotencyKey?: string; allowReferenceAdapterReplay?: boolean }): Promise<McpCallResult> {
  uuid.parse(input.institutionId); uuid.parse(input.skillId); if (input.toolId) uuid.parse(input.toolId);
  const supabase = createAdminSupabase();
  const [skillResult, toolResult] = await Promise.all([
    supabase.from("skills").select("publication_status").eq("id", input.skillId).eq("institution_id", input.institutionId).maybeSingle() as unknown as Promise<{ data: { publication_status: string } | null; error: unknown }>,
    (() => {
      const q = supabase.from("mcp_tools").select("id,name,input_schema,is_active,institution_id,connection_id,mcp_connections!inner(id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)").eq("institution_id", input.institutionId);
      return input.toolId ? q.eq("id", input.toolId).maybeSingle() : q.eq("name", input.toolName ?? "").maybeSingle();
    })(),
  ]);
  const skill = skillResult.data;
  const tool = toolResult.data;
  const toolError = toolResult.error;
  if (toolError || !tool || !skill) {
    authorizeToolCall({ offered: false, active: false, schemaValid: false, mutation: false, confirmed: false });
  }
  const argumentsValid = validateToolArguments(tool!.input_schema as object, input.value);
  authorizeToolCall({ offered: true, active: tool!.is_active && (skill as any)?.publication_status === "published", schemaValid: argumentsValid.valid, mutation: false, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey });
  const connection = secret(tool!.mcp_connections);
  return callMcpTool(connection, tool!.name, input.value, false, input.idempotencyKey);
}

export async function testTool(input: { actorId: string; institutionId: string; toolId: string; input: unknown; idempotencyKey?: string }): Promise<McpCallResult> {
  await assertAdmin(input.actorId, input.institutionId);
  const supabase = createAdminSupabase();
  const { data: tool, error: toolError } = await supabase
    .from("mcp_tools")
    .select("id,name,input_schema,is_active,institution_id,connection_id,mcp_connections!inner(id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)")
    .eq("id", input.toolId)
    .eq("institution_id", input.institutionId)
    .maybeSingle();
  if (toolError || !tool) throw new Error("MCP tool tidak ditemukan.");
  const argumentsValid = validateToolArguments(tool.input_schema as object, input.input);
  authorizeToolCall({ offered: true, active: tool.is_active, schemaValid: argumentsValid.valid, mutation: false, confirmed: true, idempotencyKey: input.idempotencyKey });
  const connection = secret(tool.mcp_connections);
  return callMcpTool(connection, tool.name, input.input, false, input.idempotencyKey);
}
export async function callWorkspaceTool(input: { institutionId: string; agentId: string; skillId: string; toolName: string; input: unknown; confirmed: boolean; idempotencyKey?: string }): Promise<McpCallResult> {
  return executeTool({ institutionId: input.institutionId, skillId: input.skillId, toolName: input.toolName, value: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey });
}

type RuntimeToolInput = {
  institutionId: string;
  toolName: string;
  input: unknown;
  mutation: boolean;
  confirmed: boolean;
  idempotencyKey?: string;
};

async function executeRuntimeTool(
  input: RuntimeToolInput,
  invoke: typeof callMcpTool,
): Promise<McpCallResult> {
  uuid.parse(input.institutionId);
  const supabase = createAdminSupabase();
  const { data: tool, error } = await supabase
    .from("mcp_tools")
    .select("id,name,input_schema,capability_metadata,is_active,mcp_connections!inner(id,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status)")
    .eq("institution_id", input.institutionId)
    .eq("name", input.toolName)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !tool) {
    authorizeToolCall({
      offered: false,
      active: false,
      schemaValid: false,
      mutation: input.mutation,
      confirmed: input.confirmed,
      idempotencyKey: input.idempotencyKey,
    });
  }

  const metadata =
    tool!.capability_metadata &&
    typeof tool!.capability_metadata === "object" &&
    !Array.isArray(tool!.capability_metadata)
      ? tool!.capability_metadata as Record<string, unknown>
      : {};
  const annotations =
    metadata.annotations &&
    typeof metadata.annotations === "object" &&
    !Array.isArray(metadata.annotations)
      ? metadata.annotations as Record<string, unknown>
      : {};
  const discoveredMutation = annotations.readOnlyHint !== true;
  if (discoveredMutation !== input.mutation) {
    throw new Error("TOOL_EFFECT_MISMATCH");
  }

  const connection = tool!.mcp_connections;
  const argumentsValid = validateToolArguments(tool!.input_schema as object, input.input);
  authorizeToolCall({
    offered: true,
    active: tool!.is_active && connection.status === "healthy",
    schemaValid: argumentsValid.valid,
    mutation: discoveredMutation,
    confirmed: input.confirmed,
    idempotencyKey: input.idempotencyKey,
  });

  return invoke(
    secret(connection),
    tool!.name,
    input.input,
    discoveredMutation,
    input.idempotencyKey,
  );
}

export function callRuntimeMcpTool(input: RuntimeToolInput): Promise<McpCallResult> {
  return executeRuntimeTool(input, callMcpTool);
}

/**
 * The caller must validate and project the raw structured result before it
 * crosses the server trust boundary.
 */
export function callRuntimeMcpToolForServerParsing(
  input: RuntimeToolInput,
): Promise<McpCallResult> {
  return executeRuntimeTool(input, callMcpToolForServerParsing);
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
