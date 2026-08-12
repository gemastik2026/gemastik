import "server-only";

import { authorizePlatform } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type DashboardMetric = number | null;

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
  generatedAt: string;
};

type DashboardDependencies = {
  authorize: (actor: VerifiedActor) => unknown;
  count: (table: string, filters?: Record<string, unknown>) => Promise<number | null>;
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

export function createPlatformDashboardService(
  dependencies: DashboardDependencies = {
    authorize: authorizePlatform,
    count: defaultCount,
    now: () => new Date(),
  },
) {
  return async function getPlatformDashboard(actor: VerifiedActor): Promise<PlatformDashboardData> {
    dependencies.authorize(actor);
    const [institutionsTotal, institutionsActive, skillsTotal, skillsPublished, knowledgeTotal, knowledgeServing, mcpTotal, mcpHealthy, mcpUnknown] = await Promise.all([
      dependencies.count("institutions"),
      dependencies.count("institutions", { status: "active" }),
      dependencies.count("skills", { archived_at: null }),
      dependencies.count("skills", { archived_at: null, publication_status: "published" }),
      dependencies.count("knowledge_sources", { is_active: true }),
      dependencies.count("knowledge_sources", { is_active: true, serving_state: "serving" }),
      dependencies.count("mcp_connections"),
      dependencies.count("mcp_connections", { status: "healthy" }),
      dependencies.count("mcp_connections", { status: "unknown" }),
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
      generatedAt: dependencies.now().toISOString(),
    };
  };
}

export const getPlatformDashboard = createPlatformDashboardService();
