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

export async function queryMcpReference(
  scope: ResourceScope,
  actorId: string,
): Promise<McpReferenceConnection[]> {
  uuid.parse(actorId);

  const supabase = createAdminSupabase();
  const { ownerScope, institutionId } = scopeColumns(scope);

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

  let connectionQuery = supabase
    .from("mcp_connections")
    .select("id, name, status") as any;

  connectionQuery = connectionQuery.eq("owner_scope", ownerScope);

  if (institutionId) {
    connectionQuery = connectionQuery.eq("institution_id", institutionId);
  } else {
    connectionQuery = connectionQuery.is("institution_id", null);
  }

  const { data: connections, error: connectionsError } = await connectionQuery.order("name");

  if (connectionsError) {
    throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  }

  if (!connections || connections.length === 0) return [];

  const connectionIds = connections.map((c: { id: string }) => c.id);

  let toolsQuery = supabase
    .from("mcp_tools")
    .select("id, name, description, input_schema, connection_id")
    .eq("is_active", true)
    .in("connection_id", connectionIds) as any;

  if (institutionId) {
    toolsQuery = toolsQuery.eq("institution_id", institutionId);
  } else {
    toolsQuery = toolsQuery.is("institution_id", null);
  }

  const { data: tools, error: toolsError } = await toolsQuery.order("name");

  if (toolsError) {
    throw new Error("Daftar alat MCP tidak dapat dimuat.");
  }

  const toolsByConnectionId = new Map<string, McpReferenceConnection["tools"]>();
  for (const tool of tools ?? []) {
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

  return connections.map((conn: { id: string; name: string; status: string | null }) => ({
    id: conn.id,
    name: conn.name,
    health: (conn.status ?? "unknown") as "healthy" | "unhealthy" | "unknown",
    tools: toolsByConnectionId.get(conn.id) ?? [],
  }));
}
