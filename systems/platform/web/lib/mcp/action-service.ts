import { revalidatePath } from "next/cache";
import type { McpAdminContext, McpCallResult, McpConnectionDetail, McpHealth } from "./types";
import type { McpCollectionPage, McpCollectionQuery } from "./queries";
import { getMcpConnectionPage, mcpApiPath } from "./queries";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import { resourceScopeFromOwner } from "@/lib/resources/scope";
import type { ResourceScope } from "@/lib/resources/scope";
import { apiServerRequest } from "@/lib/api/server-request";
import { DEFAULT_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";

const errorMap: Record<string, string> = {
  MCP_CONNECTION_NOT_FOUND: "Koneksi MCP tidak ditemukan.",
  MCP_QUALIFIED_NAME_COLLISION: "Nama tool aktif sudah digunakan.",
  MCP_DISCOVERY_FAILED: "Discovery MCP gagal. Coba lagi.",
  MCP_HEALTH_FAILED: "Pemeriksaan kesehatan gagal. Coba lagi.",
  MCP_SCOPE_FORBIDDEN: "Koneksi MCP tidak ditemukan.",
  MCP_CREDENTIAL_REQUIRED: "Bearer token diperlukan.",
  MCP_TOOL_NOT_FOUND: "Tool MCP tidak ditemukan.",
  TOOL_INACTIVE: "Tool MCP sedang tidak aktif.",
  TOOL_SCHEMA_INVALID: "Input tool tidak sesuai schema.",
  PLATFORM_OWNER_INVALID: "Instansi tujuan tidak ditemukan.",
  PLATFORM_OWNER_INACTIVE: "Instansi tujuan tidak aktif.",
};

function connectionPath(ctx: McpAdminContext, connectionId?: string) {
  const path = `${mcpApiPath(ctx.management)}/connections`;
  return connectionId ? `${path}/${encodeURIComponent(connectionId)}` : path;
}

async function request<T>(path: string, init: Parameters<typeof apiServerRequest<T>>[1]) {
  const response = await apiServerRequest<T>(path, init);
  if (!response.ok || !response.data) {
    const code = response.error ?? "REQUEST_FAILED";
    throw new Error(errorMap[code] ?? code);
  }
  return response.data;
}

type ApiHealth = {
  status: McpHealth["status"];
  checkedAt: string;
  toolCount?: number;
  latencyMs?: number;
  code?: string;
};

/** Revalidates the Platform MCP collection/detail and, for an institution-owned
 * connection, the actual owner's workspace after a mutation. Falls back to
 * Platform-only paths when the owner cannot be resolved (e.g. just deleted). */
async function revalidateMcpConnection(
  ctx: McpAdminContext,
  connectionId: string,
  ownerScopeHint?: McpConnectionDetail["connection"]["owner"],
) {
  const owner =
    ownerScopeHint ?? (await getDetail(ctx.management, connectionId))?.connection.owner ?? null;
  const scope = owner ? resourceScopeFromOwner(owner) : null;
  for (const path of resourceRevalidationPaths({
    domain: "mcp",
    scope: scope ?? { kind: "platform" },
    resourceId: connectionId,
  })) {
    revalidatePath(path);
  }
}

export async function getPage(input: {
  management: Parameters<typeof getMcpConnectionPage>[0]["management"];
  ownerFilter: Parameters<typeof getMcpConnectionPage>[0]["ownerFilter"];
  query: McpCollectionQuery;
}): Promise<McpCollectionPage> {
  return getMcpConnectionPage(input);
}

export async function getDetail(
  management: McpAdminContext["management"],
  connectionId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<McpConnectionDetail | null> {
  const params = new URLSearchParams({
    mode: "numbered",
    page: String(parsePageParam(options.page ?? 1)),
    pageSize: String(options.pageSize ?? DEFAULT_PAGE_SIZE),
  });
  const response = await apiServerRequest<McpConnectionDetail>(
    `${connectionPath({ management }, connectionId)}?${params.toString()}`,
  );
  if (response.status === 404) return null;
  if (!response.ok || !response.data) throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  return response.data;
}

export async function saveConnection(
  ctx: McpAdminContext & { targetScope?: ResourceScope },
  input: {
    name: string;
    endpoint: string;
    authType: "none" | "bearer_token";
    bearerToken?: string;
    referenceAdapter: boolean;
    id?: string;
    targetScope?: ResourceScope;
  },
): Promise<{ id: string }> {
  const { id, targetScope = ctx.targetScope, ...connection } = input;
  const result = await request<{ id: string; owner: McpConnectionDetail["connection"]["owner"] }>(
    connectionPath(ctx, id),
    {
      method: id ? "PATCH" : "POST",
      body: {
        ...connection,
        ...(!id && ctx.management.kind === "platform_admin" && targetScope?.kind === "institution"
          ? { institutionId: targetScope.institutionId }
          : {}),
      },
    },
  );
  await revalidateMcpConnection(ctx, result.id, result.owner);
  return { id: result.id };
}

export async function checkConnection(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<McpHealth> {
  const { status, checkedAt, ...metadata } = await request<ApiHealth>(
    `${connectionPath(ctx, connectionId)}/test`,
    { method: "POST" },
  );
  await revalidateMcpConnection(ctx, connectionId);
  return { status, checkedAt, metadata };
}

export async function discoverConnectionTools(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<{ revision: number; toolCount: number }> {
  const result = await request<{ revision: number; tools: unknown[] }>(
    `${connectionPath(ctx, connectionId)}/discover`,
    { method: "POST" },
  );
  await revalidateMcpConnection(ctx, connectionId);
  return { revision: result.revision, toolCount: result.tools.length };
}

export async function setToolActive(
  ctx: McpAdminContext,
  input: { connectionId: string; toolId: string; active: boolean },
): Promise<void> {
  await request(`${mcpApiPath(ctx.management)}/tools/${encodeURIComponent(input.toolId)}/active`, {
    body: { connectionId: input.connectionId, isActive: input.active },
  });
  await revalidateMcpConnection(ctx, input.connectionId);
}

export async function deleteConnection(
  ctx: McpAdminContext,
  input: { connectionId: string },
): Promise<void> {
  const detail = await getDetail(ctx.management, input.connectionId);
  await request(connectionPath(ctx, input.connectionId), { method: "DELETE" });
  if (detail) await revalidateMcpConnection(ctx, input.connectionId, detail.connection.owner);
}

export async function testTool(
  ctx: McpAdminContext,
  input: { toolId: string; input: unknown; idempotencyKey?: string },
): Promise<McpCallResult> {
  return request(`${mcpApiPath(ctx.management)}/tools/${encodeURIComponent(input.toolId)}/test`, {
    body: { arguments: input.input },
    headers: input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : undefined,
  });
}
