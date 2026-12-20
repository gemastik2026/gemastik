import "server-only";

import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import type { SummaryActivityState } from "@/lib/management/summary";
import type { PageMeta } from "@/lib/management/pagination";
import { ACTIVITY_PAGE_SIZE, pageMeta } from "@/lib/management/pagination";
import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";

type DashboardMetric = number | null;

type PlatformActivityItem = {
  id: number;
  action: string;
  objectType: string;
  result: string;
  createdAt: string;
  ownerLabel: string;
};

export type PlatformDashboardData = {
  institutions: {
    total: DashboardMetric;
    active: DashboardMetric;
    inactive: DashboardMetric;
  };
  skills: {
    total: DashboardMetric;
    published: DashboardMetric;
  };
  knowledge: {
    total: DashboardMetric;
    serving: DashboardMetric;
  };
  mcp: {
    total: DashboardMetric;
    healthy: DashboardMetric;
    attention: DashboardMetric;
  };
  activity:
    | (SummaryActivityState & {
        status: "loaded";
        items: PlatformActivityItem[];
      })
    | { status: "unavailable" };
  activityPage?: PageMeta | undefined;
  generatedAt: string;
};

type ActivityLoad = {
  items: PlatformActivityItem[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
};

type DashboardDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  count: (table: string, filters?: Record<string, unknown>) => Promise<number | null>;
  loadActivity?:
    | ((input?: {
        page?: number | undefined;
        pageSize?: number | undefined;
      }) => Promise<PlatformActivityItem[] | ActivityLoad | null>)
    | undefined;
  now: () => Date;
};

type PlatformDashboardApi = {
  institutions: { total: number; active: number };
  skills: { total: number; published: number };
  knowledge: { total: number; serving: number };
  mcp: { total: number; healthy: number; unknown: number };
  activity: PlatformActivityItem[];
  activityPage?:
    | {
        page: number;
        pageSize: number;
        totalItems: number;
        totalPages: number;
      }
    | undefined;
  generatedAt?: string | undefined;
};

const platformActivityItemSchema: z.ZodType<PlatformActivityItem> = z.object({
  id: z.number(),
  action: z.string(),
  objectType: z.string(),
  result: z.string(),
  createdAt: z.string(),
  ownerLabel: z.string(),
});
const platformDashboardApiSchema: z.ZodType<PlatformDashboardApi> = z.object({
  institutions: z.object({ total: z.number(), active: z.number() }),
  skills: z.object({ total: z.number(), published: z.number() }),
  knowledge: z.object({ total: z.number(), serving: z.number() }),
  mcp: z.object({
    total: z.number(),
    healthy: z.number(),
    unknown: z.number(),
  }),
  activity: z.array(platformActivityItemSchema),
  activityPage: z
    .object({
      page: z.number(),
      pageSize: z.number(),
      totalItems: z.number(),
      totalPages: z.number(),
    })
    .optional(),
  generatedAt: z.string().optional(),
});

async function defaultCount(
  table: string,
  filters: Record<string, unknown> = {},
): Promise<number | null> {
  try {
    const result = await apiServerRequestData(
      "/api/platform/dashboard",
      platformDashboardApiSchema,
    );
    if (!result.ok || !result.data) return null;
    const data = result.data;
    if (table === "institutions")
      return filters["status"] === "active" ? data.institutions.active : data.institutions.total;
    if (table === "skills")
      return filters["publication_status"] === "published"
        ? data.skills.published
        : data.skills.total;
    if (table === "knowledge_sources")
      return filters["serving_state"] === "serving" ? data.knowledge.serving : data.knowledge.total;
    if (table === "mcp_connections") {
      if (filters["status"] === "healthy") return data.mcp.healthy;
      if (filters["status"] === "unknown") return data.mcp.unknown;
      return data.mcp.total;
    }
    return null;
  } catch {
    return null;
  }
}

async function defaultLoadActivity(
  input: { page?: number | undefined; pageSize?: number | undefined } = {},
): Promise<ActivityLoad | null> {
  try {
    const params = new URLSearchParams();
    if (input.page && input.page > 1) params.set("page", String(input.page));
    params.set("pageSize", String(input.pageSize ?? ACTIVITY_PAGE_SIZE));
    const result = await apiServerRequestData(
      `/api/platform/dashboard?${params.toString()}`,
      platformDashboardApiSchema,
    );
    if (!result.ok || !result.data) return null;
    const activityPage = result.data.activityPage;
    const items = result.data.activity;
    return {
      items,
      page: activityPage?.page ?? input.page ?? 1,
      pageSize: activityPage?.pageSize ?? input.pageSize ?? ACTIVITY_PAGE_SIZE,
      totalItems: activityPage?.totalItems ?? items.length,
      totalPages: activityPage?.totalPages ?? (items.length > 0 ? 1 : 0),
    };
  } catch {
    return null;
  }
}

export function createPlatformDashboardService(
  dependencies: DashboardDependencies = {
    authorize: authorizePlatform,
    count: defaultCount,
    loadActivity: defaultLoadActivity,
    now: () => new Date(),
  },
) {
  return async function getPlatformDashboard(
    actor: VerifiedActor,
    options: { page?: number | undefined; pageSize?: number | undefined } = {},
  ): Promise<PlatformDashboardData> {
    dependencies.authorize(actor);
    const loadActivity = dependencies.loadActivity ?? defaultLoadActivity;
    const pageSize = options.pageSize ?? ACTIVITY_PAGE_SIZE;
    const [
      institutionsTotal,
      institutionsActive,
      skillsTotal,
      skillsPublished,
      knowledgeTotal,
      knowledgeServing,
      mcpTotal,
      mcpHealthy,
      mcpUnknown,
      activityResult,
    ] = await Promise.all([
      dependencies.count("institutions"),
      dependencies.count("institutions", { status: "active" }),
      dependencies.count("skills", { archived_at: null }),
      dependencies.count("skills", {
        archived_at: null,
        publication_status: "published",
      }),
      dependencies.count("knowledge_sources", { is_active: true }),
      dependencies.count("knowledge_sources", {
        is_active: true,
        serving_state: "serving",
      }),
      dependencies.count("mcp_connections"),
      dependencies.count("mcp_connections", { status: "healthy" }),
      dependencies.count("mcp_connections", { status: "unknown" }),
      requiredValue(loadActivity({ page: options.page ?? 1, pageSize })).catch(() => null),
    ]);

    const legacyArray = Array.isArray(activityResult);
    const activity = Array.isArray(activityResult)
      ? {
          items: activityResult,
          page: options.page ?? 1,
          pageSize,
          totalItems: activityResult.length,
          totalPages: activityResult.length > 0 ? 1 : 0,
        }
      : activityResult;

    return {
      institutions: {
        total: institutionsTotal,
        active: institutionsActive,
        inactive:
          institutionsTotal === null || institutionsActive === null
            ? null
            : Math.max(institutionsTotal - institutionsActive, 0),
      },
      skills: { total: skillsTotal, published: skillsPublished },
      knowledge: { total: knowledgeTotal, serving: knowledgeServing },
      mcp: {
        total: mcpTotal,
        healthy: mcpHealthy,
        attention:
          mcpTotal === null || mcpHealthy === null || mcpUnknown === null
            ? null
            : Math.max(mcpTotal - mcpHealthy, 0),
      },
      activity:
        activity === null ? { status: "unavailable" } : { status: "loaded", items: activity.items },
      ...(activity === null || legacyArray
        ? {}
        : {
            activityPage: pageMeta(activity.page, activity.pageSize, activity.totalItems),
          }),
      generatedAt: dependencies.now().toISOString(),
    };
  };
}

export const getPlatformDashboard = createPlatformDashboardService();

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
