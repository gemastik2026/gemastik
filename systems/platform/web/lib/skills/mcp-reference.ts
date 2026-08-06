import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  isTrustedManagementActorContext,
  resolveResourceOwnerFilter,
  type ManagementActorContext,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";

export type McpReferenceConnection = {
  id: string;
  name: string;
  health: "healthy" | "unhealthy" | "unknown";
  owner: ResourceOwnerSummary;
  tools: Array<{
    id: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
};

export type McpReferenceConnectionRecord = Omit<McpReferenceConnection, "tools">;

export type McpReferenceToolRecord = McpReferenceConnection["tools"][number] & {
  connectionId: string;
};

export type McpReferenceQueryPort = {
  listConnections(ownerFilter: ResourceOwnerFilter): Promise<McpReferenceConnectionRecord[]>;
  listTools(connectionIds: string[]): Promise<McpReferenceToolRecord[]>;
};

type ConnectionRow = {
  id: string;
  name: string;
  status: string | null;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type ToolRow = {
  id: string;
  name: string;
  description: string | null;
  input_schema: unknown;
  connection_id: string;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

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

function looseFrom(
  supabase: ReturnType<typeof createAdminSupabase>,
  table: string,
): LooseQuery {
  return supabase.from(table as never) as unknown as LooseQuery;
}

function ownerMatches(
  owner: ResourceOwnerSummary,
  ownerFilter: ResourceOwnerFilter,
): boolean {
  if (ownerFilter.kind === "all") return true;
  if (ownerFilter.kind === "platform") {
    return owner.ownerScope === "platform" && owner.institutionId === null;
  }
  return owner.ownerScope === "institution"
    && owner.institutionId === ownerFilter.institutionId;
}

function normalizeHealth(status: string | null): McpReferenceConnection["health"] {
  return status === "healthy" || status === "unhealthy" ? status : "unknown";
}

function ownerSummary(
  row: ConnectionRow,
  institutions: Map<string, InstitutionRow>,
): ResourceOwnerSummary {
  if (row.owner_scope === "platform" && row.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institution = row.institution_id
    ? institutions.get(row.institution_id)
    : undefined;
  if (row.owner_scope !== "institution" || !row.institution_id || !institution) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: row.institution_id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
}

function createSupabaseMcpReferenceQueryPort(): McpReferenceQueryPort {
  const supabase = createAdminSupabase();

  return {
    async listConnections(ownerFilter) {
      let query = looseFrom(supabase, "mcp_connections")
        .select("id,name,status,owner_scope,institution_id");
      if (ownerFilter.kind === "platform") {
        query = query.eq("owner_scope", "platform").is("institution_id", null);
      } else if (ownerFilter.kind === "institution") {
        query = query
          .eq("owner_scope", "institution")
          .eq("institution_id", ownerFilter.institutionId);
      }
      const { data, error } = await query.order("name");
      if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
      const rows = (data ?? []) as ConnectionRow[];
      const institutionIds = [...new Set(rows.flatMap((row) =>
        row.institution_id ? [row.institution_id] : []))];
      let institutions = new Map<string, InstitutionRow>();
      if (institutionIds.length > 0) {
        const result = await looseFrom(supabase, "institutions")
          .select("id,slug,name,status")
          .in("id", institutionIds)
          .order("name");
        if (result.error) throw new Error("Label pemilik MCP tidak dapat dimuat.");
        institutions = new Map(((result.data ?? []) as InstitutionRow[]).map((row) => [row.id, row]));
      }
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        health: normalizeHealth(row.status),
        owner: ownerSummary(row, institutions),
      }));
    },

    async listTools(connectionIds) {
      if (connectionIds.length === 0) return [];
      const { data, error } = await looseFrom(supabase, "mcp_tools")
        .select("id,name,description,input_schema,connection_id")
        .eq("is_active", true)
        .in("connection_id", connectionIds)
        .order("name");
      if (error) throw new Error("Daftar alat MCP tidak dapat dimuat.");
      return ((data ?? []) as ToolRow[]).map((tool) => ({
        id: tool.id,
        connectionId: tool.connection_id,
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.input_schema && typeof tool.input_schema === "object"
          ? tool.input_schema as Record<string, unknown>
          : {},
      }));
    },
  };
}

export async function queryMcpReference(
  management: ManagementActorContext,
  port: McpReferenceQueryPort = createSupabaseMcpReferenceQueryPort(),
): Promise<McpReferenceConnection[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  const ownerFilter = resolveResourceOwnerFilter(management);
  const connections = (await port.listConnections(ownerFilter))
    .filter((connection) => ownerMatches(connection.owner, ownerFilter));
  const connectionIds = connections.map((connection) => connection.id);
  const tools = await port.listTools(connectionIds);
  const allowedConnectionIds = new Set(connectionIds);
  const toolsByConnection = new Map<string, McpReferenceConnection["tools"]>();
  for (const { connectionId, ...tool } of tools) {
    if (!allowedConnectionIds.has(connectionId)) continue;
    const connectionTools = toolsByConnection.get(connectionId) ?? [];
    connectionTools.push(tool);
    toolsByConnection.set(connectionId, connectionTools);
  }
  return connections.map((connection) => ({
    ...connection,
    tools: toolsByConnection.get(connection.id) ?? [],
  }));
}
