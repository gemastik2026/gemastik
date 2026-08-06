import "server-only";

import { fromPostgresBytea } from "@/lib/mcp/crypto";
import { callMcpTool } from "@/lib/mcp/gateway";
import { validateToolArguments } from "@/lib/mcp/policy";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import type { McpConnectionSecret } from "@/lib/mcp/types";
import type { ResourceScope } from "@/lib/resources/scope";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { CreatorMcpResult } from "./contracts";

export const CREATOR_MCP_AUTHORIZATION_REQUIRED = "CREATOR_MCP_AUTHORIZATION_REQUIRED" as const;
export const CREATOR_MCP_TOOL_UNAVAILABLE = "CREATOR_MCP_TOOL_UNAVAILABLE" as const;
export const CREATOR_MCP_SCOPE_MISMATCH = "CREATOR_MCP_SCOPE_MISMATCH" as const;
export const CREATOR_MCP_READ_ONLY_REQUIRED = "CREATOR_MCP_READ_ONLY_REQUIRED" as const;
export const CREATOR_MCP_ARGUMENTS_INVALID = "CREATOR_MCP_ARGUMENTS_INVALID" as const;
export const CREATOR_MCP_CALL_FAILED = "CREATOR_MCP_CALL_FAILED" as const;
export const CREATOR_MCP_RESULT_TOO_LARGE = "CREATOR_MCP_RESULT_TOO_LARGE" as const;
export const CREATOR_MCP_CANCELLED = "CREATOR_MCP_CANCELLED" as const;

export const CREATOR_MCP_RESULT_MAX_BYTES = 128 * 1024;

export type CreatorMcpTool = {
  id: string;
  connectionId: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

type ToolListRow = {
  id: string;
  connection_id: string;
  name: string;
  qualified_name: string;
  description: string;
  input_schema: unknown;
  capability_metadata: unknown;
  is_active: boolean;
  mcp_connections?: {
    owner_scope: "platform" | "institution";
    institution_id: string | null;
    status: string;
  };
};

type ToolCallRow = ToolListRow & {
  mcp_connections?: ToolListRow["mcp_connections"] & {
    id: string;
    endpoint: string;
    reference_adapter: boolean;
    auth_type: "none" | "bearer_token";
    encrypted_credential: string | null;
    credential_iv: string | null;
    credential_tag: string | null;
  };
};

type LooseQueryResult<T> = { data: T; error: { message: string } | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  maybeSingle<T = unknown>(): Promise<LooseQueryResult<T | null>>;
  then<TResult1 = LooseQueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: LooseQueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

function looseMcpToolsQuery(supabase: ReturnType<typeof createAdminSupabase>): LooseQuery {
  return supabase.from("mcp_tools") as unknown as LooseQuery;
}

const urlPattern = /https?:\/\/[^\s"'<>]+/gi;

function error(code: string): Error {
  return Object.assign(new Error(code), { code });
}

function cancelledError(): Error {
  return error(CREATOR_MCP_CANCELLED);
}

export function isExplicitReadOnly(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const annotations = (metadata as Record<string, unknown>).annotations;
  return Boolean(
    annotations
    && typeof annotations === "object"
    && !Array.isArray(annotations)
    && (annotations as Record<string, unknown>).readOnlyHint === true,
  );
}

function connectionAllowed(
  scope: ResourceScope,
  connection: { owner_scope: "platform" | "institution"; institution_id: string | null },
): boolean {
  if (connection.owner_scope === "platform" && connection.institution_id === null) return true;
  if (scope.kind === "institution") {
    return connection.owner_scope === "institution"
      && connection.institution_id === scope.institutionId;
  }
  return false;
}

function objectSchema(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

async function assertCreatorMcpActorAuthorized(
  supabase: ReturnType<typeof createAdminSupabase>,
  scope: ResourceScope,
  actorId: string,
): Promise<void> {
  if (scope.kind === "platform") {
    const { data: profile } = await supabase
      .from("profiles")
      .select("global_role, disabled_at")
      .eq("id", actorId)
      .single();
    if (!profile || profile.disabled_at !== null || profile.global_role !== "platform_admin") {
      throw error(CREATOR_MCP_AUTHORIZATION_REQUIRED);
    }
    return;
  }

  const { data: membership } = await supabase
    .from("institution_members")
    .select("user_id, status")
    .eq("user_id", actorId)
    .eq("institution_id", scope.institutionId)
    .eq("status", "active")
    .maybeSingle();
  if (!membership) throw error(CREATOR_MCP_AUTHORIZATION_REQUIRED);
}

function projectReadOnlyTool(scope: ResourceScope, row: ToolListRow): CreatorMcpTool | null {
  const connection = row.mcp_connections;
  if (!connection) return null;
  if (!connectionAllowed(scope, connection)) return null;
  if (row.is_active !== true) return null;
  if (connection.status !== "healthy") return null;
  if (!isExplicitReadOnly(row.capability_metadata)) return null;
  const inputSchema = objectSchema(row.input_schema);
  if (!inputSchema) return null;
  return {
    id: row.id,
    connectionId: row.connection_id,
    qualifiedName: row.qualified_name,
    description: row.description ?? "",
    inputSchema,
  };
}

export async function listCreatorMcpTools(input: {
  scope: ResourceScope;
  actorId: string;
}): Promise<CreatorMcpTool[]> {
  const supabase = createAdminSupabase();
  await assertCreatorMcpActorAuthorized(supabase, input.scope, input.actorId);

  const { data, error: queryError } = await looseMcpToolsQuery(supabase)
    .select(`
      id,connection_id,name,qualified_name,description,input_schema,capability_metadata,is_active,
      mcp_connections!inner(id,owner_scope,institution_id,status)
    `)
    .eq("is_active", true)
    .eq("mcp_connections.status", "healthy");

  if (queryError) throw error(CREATOR_MCP_TOOL_UNAVAILABLE);

  const tools: CreatorMcpTool[] = [];
  for (const row of (data as ToolListRow[] | null) ?? []) {
    const tool = projectReadOnlyTool(input.scope, row);
    if (tool) tools.push(tool);
  }
  tools.sort((a, b) => a.qualifiedName.localeCompare(b.qualifiedName));
  return tools;
}

function secret(connection: NonNullable<ToolCallRow["mcp_connections"]>): McpConnectionSecret {
  return {
    id: connection.id,
    ownerScope: connection.owner_scope,
    institutionId: connection.institution_id,
    endpoint: connection.endpoint,
    referenceAdapter: connection.reference_adapter,
    authType: connection.auth_type,
    encryptedCredential: connection.encrypted_credential
      ? fromPostgresBytea(connection.encrypted_credential)
      : null,
    credentialIv: connection.credential_iv
      ? fromPostgresBytea(connection.credential_iv)
      : null,
    credentialTag: connection.credential_tag
      ? fromPostgresBytea(connection.credential_tag)
      : null,
  };
}

function redactEndpointData(value: unknown): unknown {
  if (typeof value === "string") return value.replace(urlPattern, "[REDACTED_URL]");
  if (Array.isArray(value)) return value.map(redactEndpointData);
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      output[key] = redactEndpointData(entry);
    }
    return output;
  }
  return value;
}

export async function callCreatorReadOnlyMcp(input: {
  scope: ResourceScope;
  actorId: string;
  qualifiedName: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
}): Promise<CreatorMcpResult> {
  if (input.signal.aborted) throw cancelledError();

  const supabase = createAdminSupabase();
  await assertCreatorMcpActorAuthorized(supabase, input.scope, input.actorId);

  const { data: row, error: queryError } = await looseMcpToolsQuery(supabase)
    .select(`
      id,connection_id,name,qualified_name,description,input_schema,capability_metadata,is_active,
      mcp_connections!inner(id,owner_scope,institution_id,status,endpoint,reference_adapter,auth_type,encrypted_credential,credential_iv,credential_tag)
    `)
    .eq("qualified_name", input.qualifiedName)
    .eq("is_active", true)
    .eq("mcp_connections.status", "healthy")
    .maybeSingle<ToolCallRow>();

  if (queryError || !row) throw error(CREATOR_MCP_TOOL_UNAVAILABLE);

  const tool = row;
  const connection = tool.mcp_connections;
  if (!connection) throw error(CREATOR_MCP_TOOL_UNAVAILABLE);
  if (!connectionAllowed(input.scope, connection)) throw error(CREATOR_MCP_SCOPE_MISMATCH);
  if (tool.is_active !== true || connection.status !== "healthy") {
    throw error(CREATOR_MCP_TOOL_UNAVAILABLE);
  }
  if (!isExplicitReadOnly(tool.capability_metadata)) throw error(CREATOR_MCP_READ_ONLY_REQUIRED);

  const schema = objectSchema(tool.input_schema);
  if (!schema) throw error(CREATOR_MCP_TOOL_UNAVAILABLE);

  const validation = validateToolArguments(schema, input.arguments);
  if (!validation.valid) throw error(CREATOR_MCP_ARGUMENTS_INVALID);

  if (input.signal.aborted) throw cancelledError();

  const response = await callMcpTool(
    secret(connection),
    tool.name,
    input.arguments,
    false,
    undefined,
    input.signal,
  );

  if (input.signal.aborted) throw cancelledError();
  if (response.status !== "success") {
    throw Object.assign(new Error(CREATOR_MCP_CALL_FAILED), {
      code: CREATOR_MCP_CALL_FAILED,
      retryable: response.retryable === true,
    });
  }

  const sanitized = sanitizeTrace(response.result);
  const redacted = redactEndpointData(sanitized);
  const serialized = JSON.stringify(redacted);
  // sanitizeTrace already truncates results to 32 KiB (lib/mcp/sanitize.ts), so
  // this 128 KiB bound is defense-in-depth in case that cap is ever raised.
  if (new TextEncoder().encode(serialized).byteLength > CREATOR_MCP_RESULT_MAX_BYTES) {
    throw error(CREATOR_MCP_RESULT_TOO_LARGE);
  }

  return { qualifiedName: tool.qualified_name, result: redacted };
}
