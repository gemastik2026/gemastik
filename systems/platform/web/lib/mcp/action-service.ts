import type { McpAdminContext, McpCallResult, McpHealth } from "./types";
import type { McpCollectionPage, McpCollectionQuery } from "./queries";
import { getMcpConnectionPage } from "./queries";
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

export async function getPage(
  scope: Parameters<typeof getMcpConnectionPage>[0],
  query: McpCollectionQuery,
): Promise<McpCollectionPage> {
  return getMcpConnectionPage(scope, query);
}

export async function getDetail(
  scope: Parameters<typeof getMcpConnectionDetail>[0],
  connectionId: string,
): Promise<McpConnectionDetail | null> {
  return getMcpConnectionDetail(scope, connectionId);
}

export async function saveConnection(
  ctx: McpAdminContext,
  input: {
    name: string;
    endpoint: string;
    authType: "none" | "bearer_token";
    bearerToken?: string;
    referenceAdapter: boolean;
    id?: string;
  },
): Promise<{ id: string }> {
  try {
    return await saveConnectionSvc({ ...ctx, ...input });
  } catch (error) {
    return mapError(error);
  }
}

export async function checkConnection(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<McpHealth> {
  try {
    return await checkConnectionSvc({ ...ctx, connectionId });
  } catch (error) {
    return mapError(error);
  }
}

export async function discoverConnectionTools(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<{ revision: number; toolCount: number }> {
  try {
    return await discoverConnectionToolsSvc({ ...ctx, connectionId });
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
  } catch (error) {
    return mapError(error);
  }
}

export async function deleteConnection(
  ctx: McpAdminContext,
  input: { connectionId: string },
): Promise<void> {
  try {
    await deleteConnectionSvc({ ...ctx, ...input });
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
