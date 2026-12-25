import "server-only";

import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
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

type WorkspaceOverviewLinks = {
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

const connectionListSchema = z.object({
  totalItems: z.number().optional(),
  totalCount: z.number().optional(),
});
const knowledgeStatusCountsSchema = z.object({
  counts: z.record(z.string(), z.number()),
});
const workspaceAuditSchema = z.object({
  events: z.array(
    z.object({
      id: z.number(),
      action: z.string(),
      target_type: z.string().nullish(),
      object_type: z.string().nullish(),
      result: z.string(),
      created_at: z.string(),
    }),
  ),
});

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
  const total = Object.values(counts).reduce<number>((sum, value) => sum + safeCount(value), 0);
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
  const params = new URLSearchParams({
    mode: "numbered",
    page: "1",
    pageSize: "1",
  });
  if (health) params.set("health", health);
  const result = await apiServerRequestData(
    `${base}/mcp/collection?${params}`,
    connectionListSchema,
  );
  if (!result.ok || !result.data) {
    throw new Error("Ringkasan koneksi MCP tidak dapat dimuat.");
  }
  return safeCount(result.data.totalItems ?? result.data.totalCount);
}

export async function getWorkspaceOverview({
  institutionId: _institutionId,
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
    apiServerRequestData(`${base}/knowledge/status-counts`, knowledgeStatusCountsSchema),
    apiServerRequestData(`${base}/audit?limit=8`, workspaceAuditSchema),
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
