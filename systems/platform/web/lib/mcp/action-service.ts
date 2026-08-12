import { revalidatePath } from "next/cache";
import type { McpAdminContext, McpCallResult, McpHealth } from "./types";
import type { McpCollectionPage, McpCollectionQuery } from "./queries";
import { getMcpConnectionPage } from "./queries";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import { resourceScopeFromOwner } from "@/lib/resources/scope";
import type { ResourceScope } from "@/lib/resources/scope";
import {
  getMcpConnectionDetail,
  saveConnection as saveConnectionSvc,
  checkConnection as checkConnectionSvc,
  discoverConnectionTools as discoverConnectionToolsSvc,
  setToolActive as setToolActiveSvc,
  deleteConnection as deleteConnectionSvc,
  testTool as testToolSvc,
  type McpConnectionDetail,
} from "./service";

const errorMap: Record<string, string> = {
  MCP_CONNECTION_NOT_FOUND: "Koneksi MCP tidak ditemukan.",
  MCP_QUALIFIED_NAME_COLLISION: "Nama tool aktif sudah digunakan.",
  MCP_DISCOVERY_FAILED: "Discovery MCP gagal. Coba lagi.",
  MCP_HEALTH_FAILED: "Pemeriksaan kesehatan gagal. Coba lagi.",
  MCP_SCOPE_FORBIDDEN: "Koneksi MCP tidak ditemukan.",
};

function mapError(error: unknown): never {
  if (error && typeof error === "object") {
    const msg = (error as { message?: string }).message;
    if (msg && errorMap[msg]) throw new Error(errorMap[msg]);
  }
  throw error;
}

/** Revalidates the Platform MCP collection/detail and, for an institution-owned
 * connection, the actual owner's workspace after a mutation. Falls back to
 * Platform-only paths when the owner cannot be resolved (e.g. just deleted). */
async function revalidateMcpConnection(ctx: McpAdminContext, connectionId: string, ownerScopeHint?: McpConnectionDetail["connection"]["owner"]) {
  const owner = ownerScopeHint ?? (await getMcpConnectionDetail({ management: ctx.management, connectionId }))?.connection.owner ?? null;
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
  management: Parameters<typeof getMcpConnectionDetail>[0]["management"],
  connectionId: string,
): Promise<McpConnectionDetail | null> {
  return getMcpConnectionDetail({ management, connectionId });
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
  try {
    const result = await saveConnectionSvc({ ...ctx, ...input });
    await revalidateMcpConnection(ctx, result.id);
    return result;
  } catch (error) {
    return mapError(error);
  }
}

export async function checkConnection(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<McpHealth> {
  try {
    const result = await checkConnectionSvc({ ...ctx, connectionId });
    await revalidateMcpConnection(ctx, connectionId);
    return result;
  } catch (error) {
    return mapError(error);
  }
}

export async function discoverConnectionTools(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<{ revision: number; toolCount: number }> {
  try {
    const result = await discoverConnectionToolsSvc({ ...ctx, connectionId });
    await revalidateMcpConnection(ctx, connectionId);
    return result;
  } catch (error) {
    return mapError(error);
  }
}

export async function setToolActive(
  ctx: McpAdminContext,
  input: { connectionId: string; toolId: string; active: boolean },
): Promise<void> {
  try {
    await setToolActiveSvc({ ...ctx, ...input });
    await revalidateMcpConnection(ctx, input.connectionId);
  } catch (error) {
    return mapError(error);
  }
}

export async function deleteConnection(
  ctx: McpAdminContext,
  input: { connectionId: string },
): Promise<void> {
  try {
    const detail = await getMcpConnectionDetail({ management: ctx.management, connectionId: input.connectionId });
    await deleteConnectionSvc({ ...ctx, ...input });
    await revalidateMcpConnection(ctx, input.connectionId, detail?.connection.owner);
  } catch (error) {
    return mapError(error);
  }
}

export async function testTool(
  ctx: McpAdminContext,
  input: { toolId: string; input: unknown; idempotencyKey?: string },
): Promise<McpCallResult> {
  try {
    return await testToolSvc({ ...ctx, ...input });
  } catch (error) {
    return mapError(error);
  }
}
