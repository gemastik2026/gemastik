import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { ResourceScope } from "@/lib/resources/scope";
import { scopeColumns } from "@/lib/resources/scope";

export type McpReferenceConnection = {
  id: string;
  name: string;
  health: "healthy" | "unhealthy" | "unknown";
  tools: Array<{
    id: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
};

const uuid = z.string().uuid();

type LooseQueryResult<T> = { data: T; error: { message: string } | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  in(column: string, values: string[]): LooseQuery;
  order(column: string): LooseQuery;
  then<TResult1 = LooseQueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: LooseQueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

function looseFrom(supabase: ReturnType<typeof createAdminSupabase>, table: string): LooseQuery {
  return supabase.from(table as never) as unknown as LooseQuery;
}

export async function queryMcpReference(
  scope: ResourceScope,
  actorId: string,
): Promise<McpReferenceConnection[]> {
  uuid.parse(actorId);

  const supabase = createAdminSupabase();
  const { institutionId } = scopeColumns(scope);

  if (scope.kind === "platform") {
    const { data: profile } = await supabase
      .from("profiles")
      .select("global_role, disabled_at")
      .eq("id", actorId)
      .single();

    if (!profile || profile.disabled_at !== null || profile.global_role !== "platform_admin") {
      throw new Error("Akses platform tidak valid");
    }
  } else {
    const membershipResult = await supabase
      .from("institution_members")
      .select("user_id, status, role")
      .eq("user_id", actorId)
      .eq("institution_id", institutionId!)
      .eq("status", "active")
      .maybeSingle();

    if (membershipResult.error || !membershipResult.data) {
      throw new Error("Akses instansi tidak valid");
    }
  }

  const connectionRows: Array<{ id: string; name: string; status: string | null }> = [];
  const seenConnectionIds = new Set<string>();

  if (institutionId) {
    const { data: institutionConnections, error: institutionError } = await looseFrom(supabase, "mcp_connections")
      .select("id, name, status")
      .eq("institution_id", institutionId)
      .order("name");

    if (institutionError) {
      throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
    }
    for (const connection of (institutionConnections ?? []) as Array<{ id: string; name: string; status: string | null }>) {
      seenConnectionIds.add(connection.id);
      connectionRows.push(connection);
    }

    // Workspace admins may also use platform-owned references without ever
    // seeing connection credentials. Legacy schemas without the owner_scope
    // column simply contribute no platform references.
    const { data: platformConnections, error: platformError } = await looseFrom(supabase, "mcp_connections")
      .select("id, name, status")
      .eq("owner_scope", "platform")
      .is("institution_id", null)
      .order("name");

    if (!platformError) {
      for (const connection of (platformConnections ?? []) as Array<{ id: string; name: string; status: string | null }>) {
        if (seenConnectionIds.has(connection.id)) continue;
        seenConnectionIds.add(connection.id);
        connectionRows.push(connection);
      }
    } else {
      // Unlike a legacy schema that lacks the owner_scope column (which
      // surfaces as an error here too), a genuine transient failure should be
      // distinguishable in logs. Behavior is unchanged: both degrade to no
      // platform references.
      console.error("Platform MCP reference query failed", platformError);
    }
  } else {
    const { data: platformConnections, error: connectionsError } = await looseFrom(supabase, "mcp_connections")
      .select("id, name, status")
      .eq("owner_scope", "platform")
      .is("institution_id", null)
      .order("name");

    if (connectionsError) {
      throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
    }
    for (const connection of (platformConnections ?? []) as Array<{ id: string; name: string; status: string | null }>) {
      seenConnectionIds.add(connection.id);
      connectionRows.push(connection);
    }
  }

  if (connectionRows.length === 0) return [];

  const connectionIds = connectionRows.map((connection) => connection.id);

  const toolsQuery = looseFrom(supabase, "mcp_tools")
    .select("id, name, description, input_schema, connection_id")
    .eq("is_active", true)
    .in("connection_id", connectionIds);

  const { data: tools, error: toolsError } = await toolsQuery.order("name");

  if (toolsError) {
    throw new Error("Daftar alat MCP tidak dapat dimuat.");
  }

  const toolsByConnectionId = new Map<string, McpReferenceConnection["tools"]>();
  for (const tool of (tools as Array<{
    id: string;
    name: string;
    description: string | null;
    input_schema: unknown;
    connection_id: string;
  }> | null) ?? []) {
    const list = toolsByConnectionId.get(tool.connection_id);
    const entry = {
      id: tool.id,
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: (tool.input_schema ?? {}) as Record<string, unknown>,
    };
    if (list) {
      list.push(entry);
    } else {
      toolsByConnectionId.set(tool.connection_id, [entry]);
    }
  }

  return connectionRows.map((conn) => ({
    id: conn.id,
    name: conn.name,
    health: (conn.status ?? "unknown") as "healthy" | "unhealthy" | "unknown",
    tools: toolsByConnectionId.get(conn.id) ?? [],
  }));
}
