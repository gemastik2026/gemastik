import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";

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
  institutionId: string,
  actorId: string,
): Promise<McpReferenceConnection[]> {
  uuid.parse(institutionId);
  uuid.parse(actorId);

  const supabase = createAdminSupabase();

  const { data: membership, error: membershipError } = await supabase
    .from("institution_members")
    .select("user_id, status, role")
    .eq("user_id", actorId)
    .eq("institution_id", institutionId)
    .eq("status", "active")
    .maybeSingle();

  if (membershipError || !membership) {
    throw new Error("Akses instansi tidak valid");
  }

  const { data: connections, error: connectionsError } = await supabase
    .from("mcp_connections")
    .select("id, name, status")
    .eq("institution_id", institutionId)
    .order("name");

  if (connectionsError) {
    throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  }

  if (!connections || connections.length === 0) return [];

  const connectionIds = connections.map((c) => c.id);

  const { data: tools, error: toolsError } = await supabase
    .from("mcp_tools")
    .select("id, name, description, input_schema, connection_id")
    .eq("institution_id", institutionId)
    .eq("is_active", true)
    .in("connection_id", connectionIds)
    .order("name");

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

  return connections.map((conn) => ({
    id: conn.id,
    name: conn.name,
    health: (conn.status ?? "unknown") as "healthy" | "unhealthy" | "unknown",
    tools: toolsByConnectionId.get(conn.id) ?? [],
  }));
}
