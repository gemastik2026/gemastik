import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import type { SummaryActivityItem } from "@/lib/management/summary";

export type WorkspaceConnectionCounts = {
  total: number;
  healthy: number;
  degraded: number;
  unknown: number;
};

export type WorkspaceKnowledgeCounts = {
  total: number;
  awaitingReview: number;
  ready: number;
  processing: number;
  failed: number;
};

export type WorkspaceOverviewLinks = {
  connections: string;
  addConnection: string;
  unhealthyConnections: string;
  knowledge: string;
  addSource: string;
  awaitingReview: string;
};

export type WorkspaceOverviewViewModel = {
  institutionName: string;
  connectionCounts: WorkspaceConnectionCounts;
  knowledgeCounts: WorkspaceKnowledgeCounts;
  links: WorkspaceOverviewLinks;
  activity: Array<Omit<SummaryActivityItem, "ownerLabel">>;
};

type ConnectionListResponse = {
  items?: unknown[] | undefined;
  totalItems?: number | undefined;
  totalCount?: number | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
  totalPages?: number | undefined;
};

type KnowledgeStatusCountsResponse = {
  counts: Record<string, number | undefined>;
};

type KnowledgeStatus =
  | "uploaded"
  | "parsing"
  | "awaiting_review"
  | "rejected"
  | "approved"
  | "indexing"
  | "ready"
  | "parse_failed"
  | "index_failed"
  | "pending"
  | "processing"
  | "failed"
  | "superseded";

function safeCount(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
}

function knowledgeCountsFromStatusCounts(
  counts: Record<string, number | undefined>,
): WorkspaceKnowledgeCounts {
  const count = (status: KnowledgeStatus) => safeCount(counts[status]);
  const total = (Object.keys(counts) as KnowledgeStatus[]).reduce(
    (sum, status) => sum + count(status),
    0,
  );
  return {
    total,
    awaitingReview: count("awaiting_review"),
    ready: count("ready"),
    processing:
      count("uploaded") +
      count("parsing") +
      count("indexing") +
      count("pending") +
      count("processing"),
    failed: count("parse_failed") + count("index_failed") + count("failed"),
  };
}

export function buildWorkspaceOverview(input: {
  institutionName: string;
  institutionSlug: string;
  connections: WorkspaceConnectionCounts;
  knowledge: WorkspaceKnowledgeCounts;
  activity: Array<Omit<SummaryActivityItem, "ownerLabel">>;
}): WorkspaceOverviewViewModel {
  const base = `/workspace/${input.institutionSlug}`;
  return {
    institutionName: input.institutionName,
    connectionCounts: {
      total: safeCount(input.connections.total),
      healthy: safeCount(input.connections.healthy),
      degraded: safeCount(input.connections.degraded),
      unknown: safeCount(input.connections.unknown),
    },
    knowledgeCounts: {
      total: safeCount(input.knowledge.total),
      awaitingReview: safeCount(input.knowledge.awaitingReview),
      ready: safeCount(input.knowledge.ready),
      processing: safeCount(input.knowledge.processing),
      failed: safeCount(input.knowledge.failed),
    },
    links: {
      connections: `${base}/mcp`,
      addConnection: `${base}/mcp?add=1`,
      unhealthyConnections: `${base}/mcp?health=unhealthy`,
      knowledge: `${base}/knowledge`,
      addSource: `${base}/knowledge?add=1`,
      awaitingReview: `${base}/knowledge?status=awaiting_review`,
    },
    activity: input.activity,
  };
}

async function loadConnectionCount(
  base: string,
  health?: "healthy" | "unhealthy" | "unknown",
): Promise<number> {
  const params = new URLSearchParams({ mode: "numbered", page: "1", pageSize: "1" });
  if (health) params.set("health", health);
  const result = await apiServerRequest<ConnectionListResponse>(`${base}/mcp/collection?${params}`);
  if (!result.ok || !result.data) {
    throw new Error("Ringkasan koneksi MCP tidak dapat dimuat.");
  }
  return safeCount(result.data.totalItems ?? result.data.totalCount);
}

export async function getWorkspaceOverview({
  institutionName,
  institutionSlug,
}: {
  institutionId?: string | undefined;
  institutionName: string;
  institutionSlug: string;
}) {
  const base = `/api/workspaces/${encodeURIComponent(institutionSlug)}`;
  const [
    totalConnections,
    healthyConnections,
    unhealthyConnections,
    unknownConnections,
    knowledgeCountsResult,
    activityResult,
  ] = await Promise.all([
    loadConnectionCount(base),
    loadConnectionCount(base, "healthy"),
    loadConnectionCount(base, "unhealthy"),
    loadConnectionCount(base, "unknown"),
    apiServerRequest<KnowledgeStatusCountsResponse>(`${base}/knowledge/status-counts`),
    apiServerRequest<{
      events: Array<{
        id: number;
        action: string;
        target_type?: string | null | undefined;
        object_type?: string | null | undefined;
        result: string;
        created_at: string;
      }>;
    }>(`${base}/audit?limit=8`),
  ]);

  if (!knowledgeCountsResult.ok || !knowledgeCountsResult.data) {
    throw new Error("Ringkasan Basis Pengetahuan tidak dapat dimuat.");
  }
  if (!activityResult.ok || !activityResult.data) {
    throw new Error("Aktivitas workspace tidak dapat dimuat.");
  }

  return buildWorkspaceOverview({
    institutionName,
    institutionSlug,
    connections: {
      total: totalConnections,
      healthy: healthyConnections,
      degraded: unhealthyConnections,
      unknown: unknownConnections,
    },
    knowledge: knowledgeCountsFromStatusCounts(knowledgeCountsResult.data.counts),
    activity: activityResult.data.events.map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type ?? event.target_type ?? "unknown",
      result: event.result,
      createdAt: event.created_at,
    })),
  });
}
