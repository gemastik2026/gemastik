import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  canManageOwner,
  isTrustedManagementActorContext,
  type ManagementActorContext,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import { assertPpidMcpOwner } from "@/lib/mcp/ppid-owner";
import {
  credentialKeyFromEnv,
  encryptCredential,
  fromPostgresBytea,
  toPostgresBytea,
} from "./crypto";
import { mcpEndpointOptions, validateMcpEndpoint } from "./endpoint-policy";
import {
  callMcpTool,
  callMcpToolForServerParsing,
  checkMcpConnection,
  discoverTools,
} from "./gateway";
import { authorizeToolCall, validateToolArguments } from "./policy";
import { sanitizeTrace } from "./sanitize";
import type {
  McpAdminContext,
  McpCallResult,
  McpConnectionDetail,
  McpConnectionListItem,
  McpConnectionSecret,
  McpDiscoveredTool,
  McpHealth,
} from "./types";
import { fingerprintArguments } from "@/lib/gov-agent/argument-fingerprint";
import type { ResourceScope } from "@/lib/resources/scope";

export type { McpConnectionDetail, McpConnectionListItem } from "./types";

const uuid = z.uuid();
const bearerCredential = z.string().trim().min(32);
const asBuffer = (value: string | null) => (value ? fromPostgresBytea(value) : null);

type LooseDatabaseError = { message: string; code?: string };
type LooseDatabaseResult<T> = { data: T; error: LooseDatabaseError | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  or(filter: string): LooseQuery;
  order(column: string, options?: { ascending?: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  maybeSingle<T = unknown>(): Promise<LooseDatabaseResult<T | null>>;
  then<TResult1 = LooseDatabaseResult<unknown>, TResult2 = never>(
    onfulfilled?:
      ((value: LooseDatabaseResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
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
  owner_scope: "platform" | "institution";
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
  owner_scope: "platform" | "institution";
  institution_id: string | null;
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
  mcp_connections: ConnectionSecretRow & {
    status?: "unknown" | "healthy" | "unhealthy";
    institutions?: Array<{ id: string; status: string }> | { id: string; status: string } | null;
  };
};

function secret(row: ConnectionSecretRow): McpConnectionSecret {
  return {
    id: row.id,
    ownerScope: row.owner_scope,
    institutionId: row.institution_id,
    endpoint: row.endpoint,
    referenceAdapter: row.reference_adapter,
    authType: row.auth_type,
    encryptedCredential: asBuffer(row.encrypted_credential),
    credentialIv: asBuffer(row.credential_iv),
    credentialTag: asBuffer(row.credential_tag),
  };
}

function assertTrustedManagement(management: ManagementActorContext): void {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("Koneksi MCP tidak ditemukan.");
  }
}

function managementCreateContext(management: ManagementActorContext, targetScope?: ResourceScope) {
  if (management.kind === "platform_admin") {
    const target = targetScope?.kind === "institution" ? targetScope : null;
    return {
      p_portal: "platform",
      p_context_institution_id: target?.institutionId ?? null,
      p_context_institution_slug: target?.institutionSlug ?? null,
    };
  }
  return {
    p_portal: "workspace",
    p_context_institution_id: management.scope.institutionId,
    p_context_institution_slug: management.scope.institutionSlug,
  };
}

function authorizationOwner(row: {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
}): ResourceOwnerSummary {
  return {
    ownerScope: row.owner_scope,
    institutionId: row.institution_id,
    institutionSlug: null,
    institutionName: null,
    institutionStatus: null,
  };
}

function ownerShapeIsValid(row: {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
}): boolean {
  return row.owner_scope === "platform" ? row.institution_id === null : row.institution_id !== null;
}

async function loadConnectionOwner(
  management: ManagementActorContext,
  connectionId: string,
): Promise<{ owner_scope: "platform" | "institution"; institution_id: string | null }> {
  assertTrustedManagement(management);
  const targetConnectionId = uuid.parse(connectionId);
  const { data, error } = await looseFrom(createAdminSupabase(), "mcp_connections")
    .select("id,owner_scope,institution_id")
    .eq("id", targetConnectionId)
    .maybeSingle<{
      id: string;
      owner_scope: "platform" | "institution";
      institution_id: string | null;
    }>();
  if (
    error ||
    !data ||
    !ownerShapeIsValid(data) ||
    !canManageOwner(management, authorizationOwner(data))
  ) {
    throw new Error("Koneksi MCP tidak ditemukan.");
  }
  return data;
}

async function loadConnection(
  management: ManagementActorContext,
  connectionId: string,
): Promise<{ row: LoadedConnectionRow; connection: McpConnectionSecret }> {
  const owner = await loadConnectionOwner(management, connectionId);
  const { data, error } = await looseFrom(createAdminSupabase(), "mcp_connections")
    .select(
      "id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status",
    )
    .eq("id", uuid.parse(connectionId))
    .maybeSingle<LoadedConnectionRow>();
  if (
    error ||
    !data ||
    data.owner_scope !== owner.owner_scope ||
    data.institution_id !== owner.institution_id
  ) {
    throw new Error("Koneksi MCP tidak ditemukan.");
  }
  return { row: data, connection: secret(data) };
}

async function loadOwnerSummary(row: {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
}): Promise<ResourceOwnerSummary> {
  if (row.owner_scope === "platform" && row.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  if (row.owner_scope !== "institution" || !row.institution_id) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  const { data, error } = await looseFrom(createAdminSupabase(), "institutions")
    .select("id,slug,name,status")
    .eq("id", row.institution_id)
    .maybeSingle<{ id: string; slug: string; name: string; status: "active" | "inactive" }>();
  if (error || !data) throw new Error("RESOURCE_OWNER_INVALID");
  return {
    ownerScope: "institution",
    institutionId: data.id,
    institutionSlug: data.slug,
    institutionName: data.name,
    institutionStatus: data.status,
  };
}

function listItem(
  connection: ConnectionListRow,
  owner: ResourceOwnerSummary,
): McpConnectionListItem {
  return {
    id: connection.id,
    name: connection.name,
    endpoint: connection.endpoint,
    authType: connection.auth_type,
    status: connection.status,
    discoveryRevision: connection.discovery_revision,
    lastCheckedAt: connection.last_checked_at,
    owner,
  };
}

export async function getMcpConnections(
  management: ManagementActorContext,
): Promise<McpConnectionListItem[]> {
  assertTrustedManagement(management);
  let query = looseFrom(createAdminSupabase(), "mcp_connections").select(
    "id,name,endpoint,auth_type,status,discovery_revision,last_checked_at,owner_scope,institution_id",
  );
  if (management.kind === "institution_admin") {
    query = query
      .eq("owner_scope", "institution")
      .eq("institution_id", management.scope.institutionId);
  }
  const { data, error } = await query.order("name");
  if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  const rows = (data ?? []) as ConnectionListRow[];
  return Promise.all(
    rows.map(async (connection) => listItem(connection, await loadOwnerSummary(connection))),
  );
}

export async function getMcpConnectionDetail({
  management,
  connectionId,
}: {
  management: ManagementActorContext;
  connectionId: string;
}): Promise<McpConnectionDetail | null> {
  assertTrustedManagement(management);
  const targetConnectionId = uuid.parse(connectionId);
  const supabase = createAdminSupabase();

  const connectionResult = await looseFrom(supabase, "mcp_connections")
    .select(
      "id,name,endpoint,reference_adapter,auth_type,encrypted_credential,status,health_metadata,discovery_revision,last_checked_at,owner_scope,institution_id",
    )
    .eq("id", targetConnectionId)
    .maybeSingle<ConnectionDetailRow>();
  if (connectionResult.error) throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  const connection = connectionResult.data;
  if (
    !connection ||
    !ownerShapeIsValid(connection) ||
    !canManageOwner(management, authorizationOwner(connection))
  )
    return null;
  const owner = await loadOwnerSummary(connection);

  const toolsResult = await looseFrom(supabase, "mcp_tools")
    .select(
      "id,name,qualified_name,description,input_schema,capability_metadata,discovery_revision,is_active",
    )
    .eq("connection_id", targetConnectionId)
    .eq("is_active", true)
    .order("name");
  if (toolsResult.error) throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  const tools = toolsResult.data as ToolRow[] | null;
  return {
    connection: {
      ...listItem(connection, owner),
      referenceAdapter: connection.reference_adapter,
      credentialStored: connection.encrypted_credential !== null,
      healthMetadata: connection.health_metadata,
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

export async function saveConnection(
  ctx: McpAdminContext & {
    name: string;
    endpoint: string;
    authType: "none" | "bearer_token";
    bearerToken?: string;
    referenceAdapter: boolean;
    id?: string;
    targetScope?: ResourceScope;
  },
): Promise<{ id: string }> {
  assertTrustedManagement(ctx.management);
  const endpoint = await validateMcpEndpoint(
    ctx.endpoint,
    mcpEndpointOptions(ctx.referenceAdapter),
  );
  const supabase = createAdminSupabase();

  if (ctx.id) {
    await loadConnectionOwner(ctx.management, ctx.id);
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
      p_actor_id: ctx.management.actorId,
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
    if (error || typeof data !== "string")
      throw new Error(error?.message ?? "Koneksi MCP tidak ditemukan.");
    return { id: data };
  }

  if (ctx.authType === "bearer_token" && !ctx.bearerToken?.trim())
    throw new Error("Bearer token diperlukan.");

  let encCred: string | null = null;
  let encIv: string | null = null;
  let encTag: string | null = null;
  if (ctx.authType === "none") {
    encCred = null;
    encIv = null;
    encTag = null;
  } else if (ctx.bearerToken?.trim()) {
    bearerCredential.parse(ctx.bearerToken);
    const encrypted = encryptCredential(ctx.bearerToken.trim(), credentialKeyFromEnv());
    encCred = toPostgresBytea(encrypted.ciphertext);
    encIv = toPostgresBytea(encrypted.iv);
    encTag = toPostgresBytea(encrypted.tag);
  }

  const { data, error } = await callRpc<string>(supabase, "create_mcp_connection", {
    p_actor_id: ctx.management.actorId,
    ...managementCreateContext(ctx.management, ctx.targetScope),
    p_name: ctx.name.trim(),
    p_endpoint: endpoint.toString(),
    p_reference_adapter: ctx.referenceAdapter,
    p_auth_type: ctx.authType,
    p_encrypted_credential: encCred,
    p_credential_iv: encIv,
    p_credential_tag: encTag,
  });
  if (error || typeof data !== "string")
    throw new Error(error?.message ?? "Koneksi MCP tidak dapat dibuat.");
  return { id: data };
}

export async function checkConnection(
  ctx: McpAdminContext & { connectionId: string },
): Promise<McpHealth> {
  const { connection } = await loadConnection(ctx.management, ctx.connectionId);
  const health = await checkMcpConnection(connection);
  const { error } = await callRpc(createAdminSupabase(), "record_mcp_health", {
    p_actor_id: ctx.management.actorId,
    p_connection_id: ctx.connectionId,
    p_status: health.status,
    p_health_metadata: sanitizeTrace(health.metadata),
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
  const { row, connection } = await loadConnection(ctx.management, ctx.connectionId);
  if (row.status !== "healthy") throw new Error("Discovery requires a healthy connection.");
  const tools = await discoverTools(connection);
  options.validateTools?.(tools);
  const { data, error } = await callRpc<number>(createAdminSupabase(), "replace_mcp_discovery", {
    p_actor_id: ctx.management.actorId,
    p_connection_id: ctx.connectionId,
    p_tools: tools,
    p_health: sanitizeTrace({ toolCount: tools.length, transport: "streamable-http" }),
  });
  if (error || typeof data !== "number")
    throw new Error(error?.message ?? "Discovery MCP tidak dapat disimpan.");
  return { revision: data, toolCount: tools.length };
}

export async function setToolActive(
  ctx: McpAdminContext & { connectionId: string; toolId: string; active: boolean },
): Promise<void> {
  uuid.parse(ctx.toolId);
  await loadConnectionOwner(ctx.management, ctx.connectionId);
  const { error } = await callRpc(createAdminSupabase(), "set_mcp_tool_active", {
    p_actor_id: ctx.management.actorId,
    p_connection_id: ctx.connectionId,
    p_tool_id: ctx.toolId,
    p_is_active: ctx.active,
  });
  if (error) throw new Error(error.message);
}

export async function deleteConnection(
  ctx: McpAdminContext & { connectionId: string },
): Promise<void> {
  await loadConnectionOwner(ctx.management, ctx.connectionId);
  const { error } = await callRpc(createAdminSupabase(), "delete_mcp_connection", {
    p_actor_id: ctx.management.actorId,
    p_connection_id: ctx.connectionId,
  });
  if (error) throw new Error(error.message);
}

async function executeTool(input: {
  institutionId: string;
  skillId: string;
  toolId?: string;
  toolName?: string;
  value: unknown;
  confirmed: boolean;
  idempotencyKey?: string;
  allowReferenceAdapterReplay?: boolean;
}): Promise<McpCallResult> {
  uuid.parse(input.institutionId);
  uuid.parse(input.skillId);
  if (input.toolId) uuid.parse(input.toolId);
  const supabase = createAdminSupabase();
  const [skillResult, toolResult, institutionResult] = await Promise.all([
    supabase
      .from("skills")
      .select("publication_status")
      .eq("id", input.skillId)
      .eq("institution_id", input.institutionId)
      .maybeSingle() as unknown as Promise<{
      data: { publication_status: string } | null;
      error: unknown;
    }>,
    (() => {
      const q = looseFrom(supabase, "mcp_tools")
        .select(
          "id,name,input_schema,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status)",
        )
        .eq("mcp_connections.institution_id", input.institutionId)
        .eq("mcp_connections.status", "healthy");
      return input.toolId
        ? q.eq("id", input.toolId).maybeSingle<ToolRow>()
        : q.eq("name", input.toolName ?? "").maybeSingle<ToolRow>();
    })(),
    supabase
      .from("institutions")
      .select("status")
      .eq("id", input.institutionId)
      .maybeSingle() as unknown as Promise<{ data: { status: string } | null; error: unknown }>,
  ]);
  const skill = skillResult.data;
  const tool = toolResult.data;
  const toolError = toolResult.error;
  const institutionActive = institutionResult.data?.status === "active";
  if (toolError || !tool || !skill || !institutionActive) {
    authorizeToolCall({
      offered: false,
      active: false,
      schemaValid: false,
      mutation: false,
      confirmed: false,
    });
    throw new Error("TOOL_NOT_OFFERED");
  }
  const argumentsValid = validateToolArguments(tool.input_schema as object, input.value);
  const connection = tool.mcp_connections;
  const healthy = connection.status === "healthy";
  authorizeToolCall({
    offered: true,
    active: tool.is_active && skill.publication_status === "published" && healthy,
    schemaValid: argumentsValid.valid,
    mutation: false,
    confirmed: input.confirmed,
    idempotencyKey: input.idempotencyKey,
  });
  return callMcpTool(secret(connection), tool.name, input.value, false, input.idempotencyKey);
}

export async function testTool(
  ctx: McpAdminContext & { toolId: string; input: unknown; idempotencyKey?: string },
): Promise<McpCallResult> {
  assertTrustedManagement(ctx.management);
  const targetToolId = uuid.parse(ctx.toolId);
  const { data: tool, error: toolError } = await looseFrom(createAdminSupabase(), "mcp_tools")
    .select(
      "id,name,input_schema,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status)",
    )
    .eq("id", targetToolId)
    .maybeSingle<ToolRow>();
  if (
    toolError ||
    !tool ||
    !ownerShapeIsValid(tool.mcp_connections) ||
    !canManageOwner(ctx.management, authorizationOwner(tool.mcp_connections))
  ) {
    throw new Error("MCP tool tidak ditemukan.");
  }
  const argumentsValid = validateToolArguments(tool.input_schema as object, ctx.input);
  authorizeToolCall({
    offered: true,
    active: tool.is_active,
    schemaValid: argumentsValid.valid,
    mutation: false,
    confirmed: true,
    idempotencyKey: ctx.idempotencyKey,
  });
  const connection = secret(tool.mcp_connections);
  return callMcpTool(connection, tool.name, ctx.input, false, ctx.idempotencyKey);
}
export async function callWorkspaceTool(input: {
  institutionId: string;
  agentId: string;
  skillId: string;
  toolName: string;
  input: unknown;
  confirmed: boolean;
  idempotencyKey?: string;
}): Promise<McpCallResult> {
  return executeTool({
    institutionId: input.institutionId,
    skillId: input.skillId,
    toolName: input.toolName,
    value: input.input,
    confirmed: input.confirmed,
    idempotencyKey: input.idempotencyKey,
  });
}

type RuntimeToolInput = {
  qualifiedName: string;
  input: unknown;
  mutation: boolean;
  confirmed: boolean;
  idempotencyKey?: string;
  signal?: AbortSignal;
};

export type RuntimeSubmissionValidation =
  | { status: "valid"; fingerprint: string }
  | { status: "invalid"; message: string }
  | { status: "unavailable"; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function structuredEnvelope(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  const structured = asRecord(record.structuredContent);
  if (structured) return structured;
  const content = Array.isArray(record.content) ? record.content : [];
  for (const item of content) {
    const block = asRecord(item);
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    try {
      const parsed = JSON.parse(block.text) as unknown;
      const envelope = asRecord(parsed);
      if (envelope) return envelope;
    } catch {
      // Continue looking for a structured text fallback.
    }
  }
  return null;
}

function boundedValidationMessage(data: Record<string, unknown>): string {
  const fields = Array.isArray(data.missing_fields)
    ? data.missing_fields.filter((field): field is string => typeof field === "string").slice(0, 20)
    : [];
  const issues = Array.isArray(data.issues)
    ? data.issues.filter((issue): issue is string => typeof issue === "string").slice(0, 20)
    : [];
  const detail = [...issues, ...(fields.length > 0 ? [`field: ${fields.join(", ")}`] : [])]
    .join("; ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 500);
  return detail
    ? `MCP_VALIDATION_ERROR: ${detail}`
    : "MCP_VALIDATION_ERROR: data belum memenuhi validasi layanan instansi.";
}

export async function validateRuntimeMcpTool(input: {
  qualifiedName: string;
  arguments: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<RuntimeSubmissionValidation> {
  const result = await callRuntimeMcpToolForServerParsing({
    qualifiedName: input.qualifiedName,
    input: input.arguments,
    mutation: false,
    confirmed: false,
    signal: input.signal,
  });
  if (result.status === "error") {
    return result.validationFeedback
      ? {
          status: "invalid",
          message: `MCP_VALIDATION_ERROR: ${result.validationFeedback}`.slice(0, 600),
        }
      : {
          status: "unavailable",
          message: "Validator MCP tidak tersedia; pengajuan belum dikirim.",
        };
  }
  if (result.status !== "success") {
    return {
      status: "unavailable",
      message: "Validator MCP tidak tersedia; pengajuan belum dikirim.",
    };
  }
  const envelope = structuredEnvelope(result.result);
  const data = asRecord(envelope?.data);
  if (envelope?.success !== true || !data || typeof data.valid !== "boolean") {
    return {
      status: "unavailable",
      message: "Respons validator MCP tidak dapat diverifikasi; pengajuan belum dikirim.",
    };
  }
  if (!data.valid) {
    return { status: "invalid", message: boundedValidationMessage(data) };
  }
  return { status: "valid", fingerprint: fingerprintArguments(input.arguments) };
}

function connectedInstitutionStatus(connection: ToolRow["mcp_connections"]): string | null {
  const embedded = connection.institutions;
  if (!embedded) return null;
  const institution = Array.isArray(embedded) ? embedded[0] : embedded;
  return institution.status;
}

async function executeRuntimeTool(
  input: RuntimeToolInput,
  invoke: typeof callMcpTool,
): Promise<McpCallResult> {
  const supabase = createAdminSupabase();
  const { data: tool, error } = await looseFrom(supabase, "mcp_tools")
    // The `plat`/`act` aliased embeds are filter-only sentinels for the owner
    // eligibility OR: PostgREST logic trees cannot reference embedded columns,
    // so the documented idiom is to keep a row when either sentinel is not
    // null — a Platform owner, or an institution owner with status=active.
    .select(
      "id,name,input_schema,capability_metadata,is_active,connection_id,mcp_connections!inner(id,owner_scope,institution_id,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag,status,institutions(id,status)),plat:mcp_connections(),act:mcp_connections(institutions(status))",
    )
    .eq("qualified_name", input.qualifiedName)
    .eq("is_active", true)
    .eq("mcp_connections.status", "healthy")
    .eq("plat.owner_scope", "platform")
    .eq("act.institutions.status", "active")
    .or("plat.not.is.null,act.not.is.null")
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
    throw new Error("TOOL_NOT_OFFERED");
  }

  const connection = tool.mcp_connections;
  // Defense in depth: the lookup already restricts the query to Platform or
  // active-institution owners, but the gateway still fails closed if the
  // embedded owner status is ever absent or stale.
  const ownerAllowed =
    connection.owner_scope === "platform" || connectedInstitutionStatus(connection) === "active";
  if (!ownerAllowed) {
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
    tool.capability_metadata &&
    typeof tool.capability_metadata === "object" &&
    !Array.isArray(tool.capability_metadata)
      ? (tool.capability_metadata as Record<string, unknown>)
      : {};
  const annotations =
    metadata.annotations &&
    typeof metadata.annotations === "object" &&
    !Array.isArray(metadata.annotations)
      ? (metadata.annotations as Record<string, unknown>)
      : {};
  const discoveredMutation = annotations.readOnlyHint !== true;
  if (discoveredMutation !== input.mutation) {
    throw new Error("TOOL_EFFECT_MISMATCH");
  }

  authorizeToolCall({
    offered: true,
    active: tool.is_active && connection.status === "healthy",
    // Runtime citizen submissions are validated by the institution MCP. The
    // platform still enforces discovery, ownership, effect, confirmation, and
    // idempotency policy here, but does not duplicate business schema rules.
    schemaValid: true,
    mutation: discoveredMutation,
    confirmed: input.confirmed,
    idempotencyKey: input.idempotencyKey,
  });

  const invokeInput = [
    secret(connection),
    tool.name,
    input.input,
    discoveredMutation,
    input.idempotencyKey,
  ] as const;
  return input.signal ? invoke(...invokeInput, input.signal) : invoke(...invokeInput);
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
  loadActiveTools(
    institutionId: string,
    connectionId: string,
  ): Promise<Array<{ id: string; name: string }>>;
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
  "ppid.validate_objection",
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
    throw new Error("PPID Adapter discovery catalog is not the expected eight-tool catalog.");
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
    management: ManagementActorContext;
    institutionId: string;
    endpoint: string;
    bearerToken: string;
  },
  ports: PpidAdapterSyncPorts,
): Promise<{ connectionId: string; revision: number; toolsByName: PpidAdapterToolCatalog }> {
  assertPpidMcpOwner(input.management, input.institutionId);
  bearerCredential.parse(input.bearerToken);

  const existing = await ports.findExisting(input.institutionId);

  const saveInput: Parameters<typeof saveConnection>[0] = {
    management: input.management,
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
    health = await ports.checkConnection({ management: input.management, connectionId });
  } catch {
    throw new Error("PPID Adapter health check failed.");
  }
  if (health.status !== "healthy") throw new Error("PPID Adapter health check failed.");

  let discovery: { revision: number; toolCount: number };
  try {
    discovery = await ports.discoverConnectionTools(
      { management: input.management, connectionId },
      { validateTools: assertPpidAdapterToolNames },
    );
  } catch {
    throw new Error("PPID Adapter discovery failed.");
  }
  if (discovery.toolCount !== PPID_ADAPTER_TOOL_NAMES.length) {
    throw new Error(
      `PPID Adapter discovery returned ${String(discovery.toolCount)} tools, expected ${String(PPID_ADAPTER_TOOL_NAMES.length)}`,
    );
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
  management: ManagementActorContext,
  toolId: string,
  idempotencyKey: string,
): Promise<boolean> {
  assertTrustedManagement(management);
  uuid.parse(toolId);
  uuid.parse(idempotencyKey);
  const supabase = createAdminSupabase();
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: boolean | null; error: { message: string } | null }>;
  const { data, error } = await rpc("claim_mcp_mutation_idempotency", {
    p_actor_id: management.actorId,
    ...managementCreateContext(management),
    p_target_tool_id: toolId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(error.message);
  return data === true;
}
