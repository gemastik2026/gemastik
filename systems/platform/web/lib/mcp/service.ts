import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { scopeColumns, institutionScope, type ResourceScope } from "@/lib/resources/scope";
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
import type { McpAdminContext, McpCallResult, McpConnectionSecret, McpDiscoveredTool, McpHealth } from "./types";

const uuid = z.uuid();
const bearerCredential = z.string().trim().min(32);
const asBuffer = (value: string | null) => value ? fromPostgresBytea(value) : null;

type LooseDatabaseError = { message: string; code?: string };
type LooseDatabaseResult<T> = { data: T; error: LooseDatabaseError | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  order(column: string, options?: { ascending?: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  maybeSingle<T = unknown>(): Promise<LooseDatabaseResult<T | null>>;
  then<TResult1 = LooseDatabaseResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: LooseDatabaseResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

type RpcResult<T = unknown> = { data: T; error: LooseDatabaseError | null };

function looseFrom(client: ReturnType<typeof createAdminSupabase>, table: string): LooseQuery {
  return client.from(table as never) as unknown as LooseQuery;
}

function callRpc<T = unknown>(
  client: ReturnType<typeof createAdminSupabase>,
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult<T>> {
  const rpc = client.rpc.bind(client) as unknown as (
    rpcName: string,
    rpcArgs: Record<string, unknown>,
  ) => Promise<RpcResult<T>>;
  return rpc(name, args);
}

type ConnectionSecretRow = {
  id: string;
  owner_scope: string;
  institution_id: string | null;
  endpoint: string;
  reference_adapter: boolean;
  auth_type: "none" | "bearer_token";
  encrypted_credential: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
};

type LoadedConnectionRow = ConnectionSecretRow & {
  status: "unknown" | "healthy" | "unhealthy";
};

type ConnectionListRow = {
  id: string;
  name: string;
  endpoint: string;
  auth_type: "none" | "bearer_token";
  status: "unknown" | "healthy" | "unhealthy";
  discovery_revision: number;
  last_checked_at: string | null;
};

type ConnectionDetailRow = ConnectionListRow & {
  reference_adapter: boolean;
  encrypted_credential: string | null;
  health_metadata: unknown;
};

type ToolRow = {
  id: string;
  name: string;
  qualified_name: string;
  description: string;
  input_schema: unknown;
  capability_metadata?: unknown;
  discovery_revision: number;
  is_active: boolean;
  connection_id: string;
  mcp_connections: ConnectionSecretRow & { status?: "unknown" | "healthy" | "unhealthy" };
};

function rpcScope(scope: ResourceScope) {
  const { ownerScope, institutionId } = scopeColumns(scope);
  return { p_owner_scope: ownerScope, p_institution_id: institutionId ?? null };
}

function secret(row: ConnectionSecretRow): McpConnectionSecret {
  return { id: row.id, ownerScope: row.owner_scope, institutionId: row.institution_id, endpoint: row.endpoint, referenceAdapter: row.reference_adapter, authType: row.auth_type, encryptedCredential: asBuffer(row.encrypted_credential), credentialIv: asBuffer(row.credential_iv), credentialTag: asBuffer(row.credential_tag) };
}

async function loadConnection(scope: ResourceScope, connectionId: string) {
  uuid.parse(connectionId);
  const { ownerScope, institutionId } = scopeColumns(scope);
  const supabase = createAdminSupabase();
  let query = looseFrom(supabase, "mcp_connections")
    .select("id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status")
    .eq("id", connectionId)
    .eq("owner_scope", ownerScope);
  if (institutionId) {
    query = query.eq("institution_id", institutionId);
  } else {
    query = query.is("institution_id", null);
  }
  const { data, error } = await query.maybeSingle<LoadedConnectionRow>();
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
    qualifiedName: string;
    description: string;
    inputSchema: unknown;
    capabilityMetadata: unknown;
    discoveryRevision: number;
    active: boolean;
  }>;
};

export async function getMcpConnections(scope: ResourceScope): Promise<McpConnectionListItem[]> {
  const { ownerScope, institutionId } = scopeColumns(scope);
  let query = looseFrom(createAdminSupabase(), "mcp_connections")
    .select("id,name,endpoint,auth_type,status,discovery_revision,last_checked_at")
    .eq("owner_scope", ownerScope);
  if (institutionId) {
    query = query.eq("institution_id", institutionId);
  } else {
    query = query.is("institution_id", null);
  }
  const { data, error } = await query.order("name");
  if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  return (data as ConnectionListRow[]).map((connection) => ({
    id: connection.id,
    name: connection.name,
    endpoint: connection.endpoint,
    authType: connection.auth_type,
    status: connection.status,
    discoveryRevision: connection.discovery_revision,
    lastCheckedAt: connection.last_checked_at,
  }));
}

export async function getMcpConnectionDetail(scope: ResourceScope, connectionId: string): Promise<McpConnectionDetail | null> {
  const targetConnectionId = uuid.parse(connectionId);
  const { ownerScope, institutionId } = scopeColumns(scope);
  const supabase = createAdminSupabase();

  let connQuery = looseFrom(supabase, "mcp_connections")
    .select("id,name,endpoint,reference_adapter,auth_type,encrypted_credential,status,health_metadata,discovery_revision,last_checked_at")
    .eq("id", targetConnectionId)
    .eq("owner_scope", ownerScope);
  if (institutionId) {
    connQuery = connQuery.eq("institution_id", institutionId);
  } else {
    connQuery = connQuery.is("institution_id", null);
  }

  const toolsQuery = looseFrom(supabase, "mcp_tools")
    .select("id,name,qualified_name,description,input_schema,capability_metadata,discovery_revision,is_active")
    .eq("connection_id", targetConnectionId)
    .eq("is_active", true)
    .order("name");

  const [connectionResult, toolsResult] = await Promise.all([
    connQuery.maybeSingle<ConnectionDetailRow>(),
    toolsQuery,
  ]);
  if (connectionResult.error || toolsResult.error) {
    throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  }
  if (!connectionResult.data) return null;
  const connection = connectionResult.data;
  const tools = toolsResult.data as ToolRow[] | null;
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
    tools: (tools ?? []).map((tool) => ({
      id: tool.id,
      name: tool.name,
      qualifiedName: tool.qualified_name,
      description: tool.description,
      inputSchema: tool.input_schema,
      capabilityMetadata: tool.capability_metadata,
      discoveryRevision: tool.discovery_revision,
      active: tool.is_active,
    })),
  };
}

export async function saveConnection(ctx: McpAdminContext & {
  name: string; endpoint: string; authType: "none" | "bearer_token"; bearerToken?: string; referenceAdapter: boolean; id?: string;
}): Promise<{ id: string }> {
  const endpoint = await validateMcpEndpoint(ctx.endpoint, mcpEndpointOptions(ctx.referenceAdapter));
  const supabase = createAdminSupabase();
  const scopeParams = rpcScope(ctx.scope);

  if (ctx.id) {
    const connectionId = uuid.parse(ctx.id);
    let replaceCredential = false;
    let encCred: string | null = null;
    let encIv: string | null = null;
    let encTag: string | null = null;

    if (ctx.authType === "none") {
      replaceCredential = true;
      encCred = "\\x";
      encIv = "\\x";
      encTag = "\\x";
    } else if (ctx.bearerToken?.trim()) {
      bearerCredential.parse(ctx.bearerToken);
      const encrypted = encryptCredential(ctx.bearerToken.trim(), credentialKeyFromEnv());
      replaceCredential = true;
      encCred = toPostgresBytea(encrypted.ciphertext);
      encIv = toPostgresBytea(encrypted.iv);
      encTag = toPostgresBytea(encrypted.tag);
    }

    const { data, error } = await callRpc<string>(supabase, "update_mcp_connection", {
      p_actor_id: ctx.actorId,
      ...scopeParams,
      p_connection_id: connectionId,
      p_new_name: ctx.name.trim(),
      p_new_endpoint: endpoint.toString(),
      p_new_reference_adapter: ctx.referenceAdapter,
      p_new_auth_type: ctx.authType,
      p_replace_credential: replaceCredential,
      p_new_encrypted_credential: encCred ?? "\\x",
      p_new_credential_iv: encIv ?? "\\x",
      p_new_credential_tag: encTag ?? "\\x",
    });
    if (error || typeof data !== "string") throw new Error(error?.message ?? "Koneksi MCP tidak ditemukan.");
    return { id: data };
  }

  if (ctx.authType === "bearer_token" && !ctx.bearerToken?.trim()) throw new Error("Bearer token diperlukan.");

  let encCred: string | null = null;
  let encIv: string | null = null;
  let encTag: string | null = null;
  if (ctx.authType === "none") {
    encCred = null; encIv = null; encTag = null;
  } else if (ctx.bearerToken?.trim()) {
    bearerCredential.parse(ctx.bearerToken);
    const encrypted = encryptCredential(ctx.bearerToken.trim(), credentialKeyFromEnv());
    encCred = toPostgresBytea(encrypted.ciphertext);
    encIv = toPostgresBytea(encrypted.iv);
    encTag = toPostgresBytea(encrypted.tag);
  }

  const { data, error } = await callRpc<string>(supabase, "create_mcp_connection", {
    p_actor_id: ctx.actorId,
    ...scopeParams,
    p_name: ctx.name.trim(),
    p_endpoint: endpoint.toString(),
    p_reference_adapter: ctx.referenceAdapter,
    p_auth_type: ctx.authType,
    p_encrypted_credential: encCred,
    p_credential_iv: encIv,
    p_credential_tag: encTag,
  });
  if (error || typeof data !== "string") throw new Error(error?.message ?? "Koneksi MCP tidak dapat dibuat.");
  return { id: data };
}

export async function checkConnection(ctx: McpAdminContext & { connectionId: string }): Promise<McpHealth> {
  const { supabase, connection } = await loadConnection(ctx.scope, ctx.connectionId);
  const health = await checkMcpConnection(connection);
  const supabase2 = createAdminSupabase();
  const scopeParams = rpcScope(ctx.scope);
  const { error } = await callRpc(supabase2, "record_mcp_health", {
    p_actor_id: ctx.actorId,
    ...scopeParams,
    p_connection_id: ctx.connectionId,
    p_status: health.status,
    p_health_metadata: sanitizeTrace(health.metadata) as Json,
  });
  if (error) throw new Error(error.message);
  return health;
}

export type DiscoverConnectionToolsOptions = {
  validateTools?: (tools: ReadonlyArray<McpDiscoveredTool>) => void;
};

export async function discoverConnectionTools(
  ctx: McpAdminContext & { connectionId: string },
  options: DiscoverConnectionToolsOptions = {},
): Promise<{ revision: number; toolCount: number }> {
  const { row, connection } = await loadConnection(ctx.scope, ctx.connectionId);
  if (row.status !== "healthy") throw new Error("Discovery requires a healthy connection.");
  const tools = await discoverTools(connection);
  options.validateTools?.(tools);
  const supabase = createAdminSupabase();
  const scopeParams = rpcScope(ctx.scope);
  const { data, error } = await callRpc<number>(supabase, "replace_mcp_discovery", {
    p_actor_id: ctx.actorId,
    ...scopeParams,
    p_connection_id: ctx.connectionId,
    p_tools: tools as unknown as Json,
    p_health: sanitizeTrace({ toolCount: tools.length, transport: "streamable-http" }) as Json,
  });
  if (error || typeof data !== "number") throw new Error(error?.message ?? "Discovery MCP tidak dapat disimpan.");
  return { revision: data, toolCount: tools.length };
}

export async function setToolActive(ctx: McpAdminContext & { connectionId: string; toolId: string; active: boolean }): Promise<void> {
  uuid.parse(ctx.toolId);
  uuid.parse(ctx.connectionId);
  const supabase = createAdminSupabase();
  const scopeParams = rpcScope(ctx.scope);
  const { error } = await callRpc(supabase, "set_mcp_tool_active", {
    p_actor_id: ctx.actorId,
    ...scopeParams,
    p_connection_id: ctx.connectionId,
    p_tool_id: ctx.toolId,
    p_is_active: ctx.active,
  });
  if (error) throw new Error(error.message);
}

export async function deleteConnection(ctx: McpAdminContext & { connectionId: string }): Promise<void> {
  uuid.parse(ctx.connectionId);
  const supabase = createAdminSupabase();
  const scopeParams = rpcScope(ctx.scope);
  const { error } = await callRpc(supabase, "delete_mcp_connection", {
    p_actor_id: ctx.actorId,
    ...scopeParams,
    p_connection_id: ctx.connectionId,
  });
  if (error) throw new Error(error.message);
}

async function executeTool(input: { institutionId: string; skillId: string; toolId?: string; toolName?: string; value: unknown; confirmed: boolean; idempotencyKey?: string; allowReferenceAdapterReplay?: boolean }): Promise<McpCallResult> {
  uuid.parse(input.institutionId); uuid.parse(input.skillId); if (input.toolId) uuid.parse(input.toolId);
  const supabase = createAdminSupabase();
  const [skillResult, toolResult] = await Promise.all([
    supabase.from("skills").select("publication_status").eq("id", input.skillId).eq("institution_id", input.institutionId).maybeSingle() as unknown as Promise<{ data: { publication_status: string } | null; error: unknown }>,
    (() => {
      const q = looseFrom(supabase, "mcp_tools")
        .select("id,name,input_schema,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)")
        .eq("mcp_connections.institution_id", input.institutionId);
      return input.toolId
        ? q.eq("id", input.toolId).maybeSingle<ToolRow>()
        : q.eq("name", input.toolName ?? "").maybeSingle<ToolRow>();
    })(),
  ]);
  const skill = skillResult.data;
  const tool = toolResult.data;
  const toolError = toolResult.error;
  if (toolError || !tool || !skill) {
    authorizeToolCall({ offered: false, active: false, schemaValid: false, mutation: false, confirmed: false });
  }
  const argumentsValid = validateToolArguments(tool!.input_schema as object, input.value);
  authorizeToolCall({ offered: true, active: tool!.is_active && skill?.publication_status === "published", schemaValid: argumentsValid.valid, mutation: false, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey });
  const connection = secret(tool!.mcp_connections);
  return callMcpTool(connection, tool!.name, input.value, false, input.idempotencyKey);
}

export async function testTool(ctx: McpAdminContext & { toolId: string; input: unknown; idempotencyKey?: string }): Promise<McpCallResult> {
  uuid.parse(ctx.toolId);
  const { ownerScope, institutionId } = scopeColumns(ctx.scope);
  const supabase = createAdminSupabase();
  let query = looseFrom(supabase, "mcp_tools")
    .select("id,name,input_schema,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)")
    .eq("id", ctx.toolId)
    .eq("mcp_connections.owner_scope", ownerScope);
  if (institutionId) {
    query = query.eq("mcp_connections.institution_id", institutionId);
  } else {
    query = query.is("mcp_connections.institution_id", null);
  }
  const { data: tool, error: toolError } = await query.maybeSingle<ToolRow>();
  if (toolError || !tool) throw new Error("MCP tool tidak ditemukan.");
  const argumentsValid = validateToolArguments(tool.input_schema as object, ctx.input);
  authorizeToolCall({ offered: true, active: tool.is_active, schemaValid: argumentsValid.valid, mutation: false, confirmed: true, idempotencyKey: ctx.idempotencyKey });
  const connection = secret(tool.mcp_connections);
  return callMcpTool(connection, tool.name, ctx.input, false, ctx.idempotencyKey);
}
export async function callWorkspaceTool(input: { institutionId: string; agentId: string; skillId: string; toolName: string; input: unknown; confirmed: boolean; idempotencyKey?: string }): Promise<McpCallResult> {
  return executeTool({ institutionId: input.institutionId, skillId: input.skillId, toolName: input.toolName, value: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey });
}

type RuntimeToolInput = {
  qualifiedName: string;
  input: unknown;
  mutation: boolean;
  confirmed: boolean;
  idempotencyKey?: string;
};

async function executeRuntimeTool(
  input: RuntimeToolInput,
  invoke: typeof callMcpTool,
): Promise<McpCallResult> {
  const supabase = createAdminSupabase();
  const { data: tool, error } = await looseFrom(supabase, "mcp_tools")
    .select("id,name,input_schema,capability_metadata,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status)")
    .eq("qualified_name", input.qualifiedName)
    .eq("is_active", true)
    .eq("mcp_connections.status", "healthy")
    .maybeSingle<ToolRow>();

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

export function callRuntimeMcpToolForServerParsing(
  input: RuntimeToolInput,
): Promise<McpCallResult> {
  return executeRuntimeTool(input, callMcpToolForServerParsing);
}

export type PpidAdapterSyncPorts = {
  findExisting(institutionId: string): Promise<{ id: string } | null>;
  saveConnection(input: Parameters<typeof saveConnection>[0]): Promise<{ id: string }>;
  checkConnection(input: Parameters<typeof checkConnection>[0]): Promise<McpHealth>;
  discoverConnectionTools(
    input: Parameters<typeof discoverConnectionTools>[0],
    options?: DiscoverConnectionToolsOptions,
  ): Promise<{ revision: number; toolCount: number }>;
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
    async discoverConnectionTools(input, options) {
      return discoverConnectionTools(input, options);
    },
    async loadActiveTools(institutionId, connectionId) {
      const { data } = await looseFrom(supabase, "mcp_tools")
        .select("id, name")
        .eq("connection_id", connectionId)
        .eq("is_active", true);
      return (data as Array<{ id: string; name: string }> | null) ?? [];
    },
  };
}

export const PPID_ADAPTER_TOOL_NAMES = [
  "ppid.validate_information_request",
  "ppid.create_information_request",
  "ppid.create_objection",
  "ppid.lookup_status",
  "ppid.search_public_information",
  "ppid.get_service_statistics",
  "ppid.reconcile_information_request",
] as const;

export type PpidAdapterToolName = (typeof PPID_ADAPTER_TOOL_NAMES)[number];
export type PpidAdapterToolCatalog = Record<PpidAdapterToolName, string>;

export function assertPpidAdapterToolNames(
  tools: ReadonlyArray<Pick<McpDiscoveredTool, "name">>,
): void {
  const names = tools.map((tool) => tool.name).sort();
  const expected = [...PPID_ADAPTER_TOOL_NAMES].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
    throw new Error("PPID Adapter discovery catalog is not the expected seven-tool catalog.");
  }
}

export function assertPpidAdapterToolCatalog(
  tools: ReadonlyArray<{ id: string; name: string }>,
): PpidAdapterToolCatalog {
  assertPpidAdapterToolNames(tools);

  const toolsByName = Object.fromEntries(tools.map((tool) => [tool.name, tool.id]));
  return toolsByName as PpidAdapterToolCatalog;
}

export async function syncPpidAdapterConnection(
  input: {
    actorId: string;
    institutionId: string;
    institutionSlug: string;
    endpoint: string;
    bearerToken: string;
  },
  ports: PpidAdapterSyncPorts,
): Promise<{ connectionId: string; revision: number; toolsByName: PpidAdapterToolCatalog }> {
  bearerCredential.parse(input.bearerToken);
  const scope = institutionScope({
    institutionId: input.institutionId,
    institutionSlug: input.institutionSlug,
  });

  const existing = await ports.findExisting(input.institutionId);

  const saveInput: Parameters<typeof saveConnection>[0] = {
    actorId: input.actorId,
    scope,
    name: "PPID Adapter",
    endpoint: input.endpoint,
    authType: "bearer_token",
    bearerToken: input.bearerToken,
    referenceAdapter: false,
  };
  if (existing) saveInput.id = existing.id;

  const { id: connectionId } = await ports.saveConnection(saveInput);

  let health: McpHealth;
  try {
    health = await ports.checkConnection({ actorId: input.actorId, scope, connectionId });
  } catch {
    throw new Error("PPID Adapter health check failed.");
  }
  if (health.status !== "healthy") throw new Error("PPID Adapter health check failed.");

  let discovery: { revision: number; toolCount: number };
  try {
    discovery = await ports.discoverConnectionTools(
      { actorId: input.actorId, scope, connectionId },
      { validateTools: assertPpidAdapterToolNames },
    );
  } catch {
    throw new Error("PPID Adapter discovery failed.");
  }
  if (discovery.toolCount !== 7) {
    throw new Error(`PPID Adapter discovery returned ${discovery.toolCount} tools, expected 7`);
  }

  let activeTools: Array<{ id: string; name: string }>;
  try {
    activeTools = await ports.loadActiveTools(input.institutionId, connectionId);
  } catch {
    throw new Error("PPID Adapter active-tool loading failed.");
  }

  return {
    connectionId,
    revision: discovery.revision,
    toolsByName: assertPpidAdapterToolCatalog(activeTools),
  };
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
