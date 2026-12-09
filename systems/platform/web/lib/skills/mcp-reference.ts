import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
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

function createApiMcpReferenceQueryPort(): McpReferenceQueryPort {
  let cached: Promise<McpReferenceConnection[]> | null = null;
  async function load(): Promise<McpReferenceConnection[]> {
    cached ??= apiServerRequest<{ connections: McpReferenceConnection[] }>(
      "/api/mcp-reference",
    ).then((result) => {
      if (!result.ok || !result.data) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
      return result.data.connections;
    });
    return cached;
  }
  return {
    async listConnections(ownerFilter) {
      return (await load())
        .filter((connection) => ownerMatches(connection.owner, ownerFilter))
        .map(({ tools: _tools, ...connection }) => connection);
    },
    async listTools(connectionIds) {
      const ids = new Set(connectionIds);
      return (await load()).flatMap((connection) => (
        connection.tools
          .filter(() => ids.has(connection.id))
          .map((tool) => ({ ...tool, connectionId: connection.id }))
      ));
    },
  };
}

export async function queryMcpReference(
  management: ManagementActorContext,
  port?: McpReferenceQueryPort,
): Promise<McpReferenceConnection[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  const ownerFilter = resolveResourceOwnerFilter(management);
  const queryPort = port ?? createApiMcpReferenceQueryPort();
  const connections = (await queryPort.listConnections(ownerFilter))
    .filter((connection) => ownerMatches(connection.owner, ownerFilter));
  const connectionIds = connections.map((connection) => connection.id);
  const tools = await queryPort.listTools(connectionIds);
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
