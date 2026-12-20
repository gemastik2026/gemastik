import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import {
  isTrustedManagementActorContext,
  type ManagementActorContext,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import { mcpApiPath } from "./queries";
import { DEFAULT_PAGE_SIZE, pageMeta, type PageMeta } from "@/lib/management/pagination";

export type McpCatalogItem = {
  id: string;
  connectionId: string;
  connectionName: string;
  uri: string;
  name: string;
  description: string;
  digest: string;
  revision: number;
  isActive: boolean;
  resourceCount: number;
  updatedAt: string;
  connection: {
    id: string;
    name: string;
    status: string | null;
    discoveryRevision: number;
  };
  owner: ResourceOwnerSummary;
};

export type McpCatalogResource = {
  path: string;
  uri: string;
  mimeType: string;
  byteSize: number;
  content: string | null;
};

export type McpCatalogDetail = {
  skill: McpCatalogItem;
  instructions: string;
  resources: McpCatalogResource[];
};

export type McpCatalogPage = PageMeta & {
  items: McpCatalogItem[];
  filtered: boolean;
};

function catalogPath(management: ManagementActorContext, skillId?: string) {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  const base = `${mcpApiPath(management)}/catalog`;
  return skillId ? `${base}/${encodeURIComponent(skillId)}` : base;
}

export async function getMcpCatalogPage(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  search?: string | undefined;
  status?: "active" | "all" | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}): Promise<McpCatalogPage> {
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
  const params = new URLSearchParams({
    mode: "numbered",
    page: String(page),
    pageSize: String(pageSize),
  });
  if (input.search) params.set("search", input.search);
  if (input.status && input.status !== "active") params.set("status", input.status);
  if (input.management.kind === "platform_admin") {
    if (input.ownerFilter.kind === "platform") params.set("owner", "platform");
    else if (input.ownerFilter.kind === "institution") {
      params.set("owner", input.ownerFilter.institutionId);
    }
  }
  const response = await apiServerRequest<{
    items?: McpCatalogItem[] | undefined;
    page?: number | undefined;
    pageSize?: number | undefined;
    totalItems?: number | undefined;
    totalPages?: number | undefined;
    filtered?: boolean | undefined;
  }>(`${catalogPath(input.management)}?${params.toString()}`);
  if (!response.ok || !response.data) throw new Error("Katalog Skill MCP tidak dapat dimuat.");
  const items = response.data.items ?? [];
  const meta = pageMeta(
    response.data.page ?? page,
    response.data.pageSize ?? pageSize,
    response.data.totalItems ?? items.length,
  );
  return {
    items,
    filtered:
      response.data.filtered ??
      Boolean(
        input.search ||
        (input.management.kind === "platform_admin" && input.ownerFilter.kind !== "all"),
      ),
    ...meta,
  };
}

export async function getMcpCatalogEntry(
  management: ManagementActorContext,
  skillId: string,
): Promise<McpCatalogDetail | null> {
  const response = await apiServerRequest<McpCatalogDetail>(catalogPath(management, skillId));
  if (response.status === 404) return null;
  if (!response.ok || !response.data) throw new Error("Detail Skill MCP tidak dapat dimuat.");
  return response.data;
}
