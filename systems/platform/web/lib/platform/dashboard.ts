import "server-only";

import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import type { SummaryActivityState } from "@/lib/management/summary";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type DashboardMetric = number | null;

export type PlatformActivityItem = {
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
  activity: SummaryActivityState & { status: "loaded"; items: PlatformActivityItem[] } | { status: "unavailable" };
  generatedAt: string;
};

type DashboardDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  count: (table: string, filters?: Record<string, unknown>) => Promise<number | null>;
  loadActivity?: () => Promise<PlatformActivityItem[] | null>;
  now: () => Date;
};

async function defaultCount(
  table: string,
  filters: Record<string, unknown> = {},
): Promise<number | null> {
  try {
    const supabase = createAdminSupabase();
    let query = supabase.from(table as never).select("id", { count: "exact", head: true });
    for (const [column, value] of Object.entries(filters)) {
      query = value === null
        ? query.is(column as never, null)
        : query.eq(column as never, value as never);
    }
    const result = await query;
    if (result.error) return null;
    return result.count ?? 0;
  } catch {
    return null;
  }
}

async function defaultLoadActivity(): Promise<PlatformActivityItem[] | null> {
  try {
    const supabase = createAdminSupabase();
    const { data: events, error: eventsError } = await supabase
      .from("audit_events")
      .select("id,institution_id,action,object_type,result,created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(8);
    if (eventsError) return null;

    const institutionIds = [...new Set((events ?? [])
      .map((event) => event.institution_id)
      .filter((institutionId): institutionId is string => institutionId !== null))];
    const institutionNames = new Map<string, string>();
    if (institutionIds.length > 0) {
      const { data: institutions, error: institutionsError } = await supabase
        .from("institutions")
        .select("id,name")
        .in("id", institutionIds);
      if (institutionsError) return null;
      for (const institution of institutions ?? []) institutionNames.set(institution.id, institution.name);
    }

    return (events ?? []).map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type,
      result: event.result,
      createdAt: event.created_at,
      ownerLabel: event.institution_id === null
        ? "Platform"
        : institutionNames.get(event.institution_id) ?? "Instansi tidak tersedia",
    }));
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
  return async function getPlatformDashboard(actor: VerifiedActor): Promise<PlatformDashboardData> {
    dependencies.authorize(actor);
    const loadActivity = dependencies.loadActivity ?? defaultLoadActivity;
    const [institutionsTotal, institutionsActive, skillsTotal, skillsPublished, knowledgeTotal, knowledgeServing, mcpTotal, mcpHealthy, mcpUnknown, activityItems] = await Promise.all([
      dependencies.count("institutions"),
      dependencies.count("institutions", { status: "active" }),
      dependencies.count("skills", { archived_at: null }),
      dependencies.count("skills", { archived_at: null, publication_status: "published" }),
      dependencies.count("knowledge_sources", { is_active: true }),
      dependencies.count("knowledge_sources", { is_active: true, serving_state: "serving" }),
      dependencies.count("mcp_connections"),
      dependencies.count("mcp_connections", { status: "healthy" }),
      dependencies.count("mcp_connections", { status: "unknown" }),
      loadActivity().catch(() => null),
    ]);

    return {
      institutions: {
        total: institutionsTotal,
        active: institutionsActive,
        inactive: institutionsTotal === null || institutionsActive === null
          ? null
          : Math.max(institutionsTotal - institutionsActive, 0),
      },
      skills: { total: skillsTotal, published: skillsPublished },
      knowledge: { total: knowledgeTotal, serving: knowledgeServing },
      mcp: {
        total: mcpTotal,
        healthy: mcpHealthy,
        attention: mcpTotal === null || mcpHealthy === null || mcpUnknown === null
          ? null
          : Math.max(mcpTotal - mcpHealthy, 0),
      },
      activity: activityItems === null
        ? { status: "unavailable" }
        : { status: "loaded", items: activityItems },
      generatedAt: dependencies.now().toISOString(),
    };
  };
}

export const getPlatformDashboard = createPlatformDashboardService();
