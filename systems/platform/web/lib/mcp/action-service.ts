import { revalidatePath } from "next/cache";
import type { McpAdminContext, McpCallResult, McpConnectionDetail, McpHealth } from "./types";
import type { McpCollectionPage, McpCollectionQuery } from "./queries";
import { getMcpConnectionPage, mcpApiPath } from "./queries";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import { resourceScopeFromOwner } from "@/lib/resources/scope";
import type { ResourceScope } from "@/lib/resources/scope";
import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { apiServerRequest, type ApiServerRequestInit } from "@/lib/api/server-request";
import {
  mcpCallResultSchema,
  mcpConnectionDetailSchema,
  mcpConnectionSchema,
  resourceOwnerSummarySchema,
} from "./api-schemas";
import { DEFAULT_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";

const errorMap: Record<string, string> = {
  MCP_CONNECTION_NOT_FOUND: "Koneksi MCP tidak ditemukan.",
  MCP_QUALIFIED_NAME_COLLISION: "Nama tool aktif sudah digunakan.",
  MCP_DISCOVERY_FAILED: "Discovery MCP gagal. Coba lagi.",
  MCP_HEALTH_FAILED: "Pemeriksaan kesehatan gagal. Coba lagi.",
  MCP_SCOPE_FORBIDDEN: "Koneksi MCP tidak ditemukan.",
  MCP_CREDENTIAL_REQUIRED: "Bearer token diperlukan.",
  MCP_TOOL_NOT_FOUND: "Tool MCP tidak ditemukan.",
  MCP_OWNER_REQUIRED: "Pilih pemilik koneksi (instansi atau platform).",
  MCP_OWNER_FORBIDDEN: "Pemilik koneksi tidak boleh diubah dari workspace.",
  MCP_ENDPOINT_ALREADY_REGISTERED:
    "Endpoint ini sudah terdaftar. Gunakan koneksi yang ada atau pilih endpoint lain.",
  MCP_CONNECTION_NAME_CONFLICT: "Nama koneksi sudah dipakai pada pemilik ini.",
  MCP_URL_INVALID: "Format endpoint MCP tidak valid.",
  MCP_URL_CREDENTIALS: "Endpoint MCP tidak boleh memuat kredensial di URL.",
  MCP_URL_FRAGMENT: "Endpoint MCP tidak boleh memuat fragmen (#).",
  MCP_LOOPBACK_FORBIDDEN: "Endpoint MCP harus HTTPS dan tidak boleh mengarah ke loopback.",
  MCP_PORT_FORBIDDEN: "Port endpoint MCP tidak diizinkan.",
  MCP_DNS: "Hostname endpoint MCP tidak dapat diresolusikan.",
  MCP_DNS_TIMEOUT: "Pemeriksaan hostname endpoint MCP melebihi batas waktu.",
  MCP_PRIVATE_ADDRESS: "Endpoint MCP mengarah ke alamat privat yang diblokir.",
  MCP_REDIRECT_FORBIDDEN: "Endpoint MCP mengalihkan ke alamat lain. Gunakan URL akhir langsung.",
  MCP_UNAVAILABLE: "Server MCP tidak dapat dihubungi.",
  MCP_PUBLICATION_REVISION_CONFLICT:
    "Revisi publikasi sudah berubah di tab lain. Muat ulang data sebelum melanjutkan.",
  MCP_PUBLICATION_DISCOVERY_REQUIRED: "Discovery yang valid diperlukan sebelum publikasi.",
  TOOL_INACTIVE: "Tool MCP sedang tidak aktif.",
  TOOL_SCHEMA_INVALID: "Input tool tidak sesuai schema.",
  PLATFORM_OWNER_INVALID: "Instansi tujuan tidak ditemukan.",
  PLATFORM_OWNER_INACTIVE: "Instansi tujuan tidak aktif.",
};

function connectionPath(ctx: McpAdminContext, connectionId?: string) {
  const path = `${mcpApiPath(ctx.management)}/connections`;
  return connectionId ? `${path}/${encodeURIComponent(connectionId)}` : path;
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: ApiServerRequestInit,
): Promise<T> {
  const response = await apiServerRequestData(path, schema, init);
  if (!response.ok || !response.data) {
    const code = response.error ?? "REQUEST_FAILED";
    throw new Error(errorMap[code] ?? code);
  }
  return response.data;
}

async function requestVoid(path: string, init?: ApiServerRequestInit): Promise<void> {
  const response =
    init === undefined ? await apiServerRequest(path) : await apiServerRequest(path, init);
  if (!response.ok) {
    const code = response.error ?? "REQUEST_FAILED";
    throw new Error(errorMap[code] ?? code);
  }
}

const apiHealthSchema = z
  .object({
    status: z.enum(["healthy", "unhealthy"]),
    checkedAt: z.string(),
    toolCount: z.number().optional(),
    latencyMs: z.number().optional(),
    code: z.string().optional(),
  })
  .loose();
const saveConnectionResultSchema = z.object({
  id: z.string(),
  owner: resourceOwnerSummarySchema,
});
const discoverConnectionToolsSchema = z.object({
  revision: z.number(),
  tools: z.array(z.unknown()),
});
const publicationResultSchema = z.object({ connection: mcpConnectionSchema });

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
  options: { page?: number | undefined; pageSize?: number | undefined } = {},
): Promise<McpConnectionDetail | null> {
  const params = new URLSearchParams({
    mode: "numbered",
    page: String(parsePageParam(options.page ?? 1)),
    pageSize: String(options.pageSize ?? DEFAULT_PAGE_SIZE),
  });
  const connectionPathValue = connectionPath({ management }, connectionId);
  const response = await apiServerRequestData(
    `${connectionPathValue}?${params.toString()}`,
    mcpConnectionDetailSchema,
  );
  if (response.status === 404) return null;
  if (!response.ok || !response.data) throw new Error("Detail koneksi MCP tidak dapat dimuat.");
  return response.data;
}

export async function saveConnection(
  ctx: McpAdminContext & { targetScope?: ResourceScope | undefined },
  input: {
    name: string;
    endpoint: string;
    authType: "none" | "bearer_token";
    bearerToken?: string | undefined;
    referenceAdapter: boolean;
    id?: string | undefined;
    targetScope?: ResourceScope | undefined;
  },
): Promise<{ id: string }> {
  const { id, targetScope = ctx.targetScope, ...connection } = input;
  const result = await request(connectionPath(ctx, id), saveConnectionResultSchema, {
    method: id ? "PATCH" : "POST",
    body: {
      ...connection,
      ...(!id && ctx.management.kind === "platform_admin"
        ? targetScope?.kind === "institution"
          ? { institutionId: targetScope.institutionId }
          : { ownerScope: "platform" }
        : {}),
    },
  });
  await revalidateMcpConnection(ctx, result.id, result.owner);
  return { id: result.id };
}

export async function checkConnection(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<McpHealth> {
  const { status, checkedAt, ...metadata } = await request(
    `${connectionPath(ctx, connectionId)}/test`,
    apiHealthSchema,
    { method: "POST" },
  );
  await revalidateMcpConnection(ctx, connectionId);
  return { status, checkedAt, metadata };
}

export async function discoverConnectionTools(
  ctx: McpAdminContext,
  connectionId: string,
): Promise<{ revision: number; toolCount: number }> {
  const result = await request(
    `${connectionPath(ctx, connectionId)}/discover`,
    discoverConnectionToolsSchema,
    { method: "POST" },
  );
  await revalidateMcpConnection(ctx, connectionId);
  return { revision: result.revision, toolCount: result.tools.length };
}

export async function setToolActive(
  ctx: McpAdminContext,
  input: { connectionId: string; toolId: string; active: boolean },
): Promise<void> {
  await requestVoid(
    `${connectionPath(ctx, input.connectionId)}/tools/${encodeURIComponent(input.toolId)}/active`,
    { body: { isActive: input.active } },
  );
  await revalidateMcpConnection(ctx, input.connectionId);
}

export async function setPublication(
  ctx: McpAdminContext,
  input: {
    connectionId: string;
    published: boolean;
    expectedDiscoveryRevision?: number | undefined;
    expectedPublishedRevision?: number | undefined;
  },
): Promise<{ isPublished: boolean; publishedRevision: number | null }> {
  const result = await request(
    `${connectionPath(ctx, input.connectionId)}/publication`,
    publicationResultSchema,
    {
      method: "PUT",
      body: {
        published: input.published,
        ...(input.expectedDiscoveryRevision !== undefined
          ? { expectedDiscoveryRevision: input.expectedDiscoveryRevision }
          : {}),
        ...(input.expectedPublishedRevision !== undefined
          ? { expectedPublishedRevision: input.expectedPublishedRevision }
          : {}),
      },
    },
  );
  await revalidateMcpConnection(ctx, input.connectionId, result.connection.owner);
  return {
    isPublished: result.connection.publication?.isPublished ?? false,
    publishedRevision: result.connection.publication?.publishedRevision ?? null,
  };
}

export async function deleteConnection(
  ctx: McpAdminContext,
  input: { connectionId: string },
): Promise<void> {
  const detail = await getDetail(ctx.management, input.connectionId);
  await requestVoid(connectionPath(ctx, input.connectionId), { method: "DELETE" });
  if (detail) await revalidateMcpConnection(ctx, input.connectionId, detail.connection.owner);
}

export async function testTool(
  ctx: McpAdminContext,
  input: {
    connectionId: string;
    toolId: string;
    input: unknown;
    idempotencyKey?: string | undefined;
  },
): Promise<McpCallResult> {
  return request(
    `${connectionPath(ctx, input.connectionId)}/tools/${encodeURIComponent(input.toolId)}/test`,
    mcpCallResultSchema,
    {
      body: { arguments: input.input },
      headers: input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : undefined,
    },
  );
}
