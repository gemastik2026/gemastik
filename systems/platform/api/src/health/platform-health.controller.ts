import { Controller, Get } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { RequestActor } from "../common/actor";
import { requirePlatformAdmin } from "../common/access";
import { CurrentActor } from "../common/current-actor.decorator";

type KnowledgeJobRow = {
  status: string;
  created_at: Date;
  available_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  lease_expires_at: Date | null;
};

type CountRow = { status: string; count: string | number };

export type PlatformHealthMetrics = {
  checkedAt: string;
  knowledgeWorker: {
    available: boolean;
    lastJobAt: string | null;
    oldestPendingActivityAt: string | null;
    expiredProcessingCount: number;
    latestFailedAt: string | null;
    counts: Record<string, number>;
  };
  mcp: {
    available: boolean;
    counts: Record<string, number>;
  };
  scraping: {
    available: boolean;
    lastHeartbeatAt: string | null;
    candidateQueueDepth: number;
    promotionQueueDepth: number;
  };
};

/**
 * Admin-only database metrics used by the management health page. Only
 * aggregate counts and timestamps are exposed; tenant identifiers, prompts,
 * connection secrets and stored content never leave the API.
 */
@Controller("platform/health")
export class PlatformHealthController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Get(["metrics", ""])
  async metrics(@CurrentActor() actor: RequestActor | undefined): Promise<PlatformHealthMetrics> {
    requirePlatformAdmin(actor);
    const [knowledgeWorker, mcp, scraping] = await Promise.all([
      this.knowledgeMetrics(),
      this.mcpMetrics(),
      this.scrapingMetrics(),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      knowledgeWorker,
      mcp,
      scraping,
    };
  }

  private async knowledgeMetrics(): Promise<PlatformHealthMetrics["knowledgeWorker"]> {
    try {
      const rows = await this.dataSource.query<KnowledgeJobRow[]>(
        `select status::text as status, created_at, available_at, started_at,
                completed_at, lease_expires_at
           from public.knowledge_jobs`,
      );
      const counts: Record<string, number> = {};
      let latest: string | null = null;
      let oldestPendingActivityAt: string | null = null;
      let expiredProcessingCount = 0;
      let latestFailedAt: string | null = null;
      const now = Date.now();
      for (const job of rows) {
        counts[job.status] = (counts[job.status] ?? 0) + 1;
        const timestamp = [job.completed_at, job.started_at, job.created_at]
          .filter((value): value is Date => value instanceof Date)
          .reduce<Date | null>(
            (latestValue, value) =>
              latestValue === null || value.getTime() > latestValue.getTime() ? value : latestValue,
            null,
          );
        if (timestamp) {
          const iso = timestamp.toISOString();
          if (!latest || iso > latest) latest = iso;
          if (job.status === "failed" && (!latestFailedAt || iso > latestFailedAt))
            latestFailedAt = iso;
        }
        if (job.status === "pending") {
          const activity = job.started_at ?? job.available_at;
          if (activity) {
            const iso = activity.toISOString();
            if (!oldestPendingActivityAt || iso < oldestPendingActivityAt)
              oldestPendingActivityAt = iso;
          }
        }
        if (
          job.status === "processing" &&
          (!job.lease_expires_at || job.lease_expires_at.getTime() <= now)
        ) {
          expiredProcessingCount += 1;
        }
      }
      return {
        available: true,
        lastJobAt: latest,
        oldestPendingActivityAt,
        expiredProcessingCount,
        latestFailedAt,
        counts,
      };
    } catch {
      return {
        available: false,
        lastJobAt: null,
        oldestPendingActivityAt: null,
        expiredProcessingCount: 0,
        latestFailedAt: null,
        counts: {},
      };
    }
  }

  private async mcpMetrics(): Promise<PlatformHealthMetrics["mcp"]> {
    try {
      const rows = await this.dataSource.query<CountRow[]>(
        `select status::text as status, count(*)::int as count
           from public.mcp_connections
          group by status`,
      );
      const counts: Record<string, number> = { healthy: 0, unhealthy: 0, unknown: 0 };
      for (const row of rows) counts[row.status] = Number(row.count);
      return { available: true, counts };
    } catch {
      return { available: false, counts: {} };
    }
  }

  private async scrapingMetrics(): Promise<PlatformHealthMetrics["scraping"]> {
    try {
      const [heartbeatRows, candidateRows] = await Promise.all([
        this.dataSource.query<Array<{ last_heartbeat_at: Date | null }>>(
          `select last_heartbeat_at
             from public.web_scrape_workers
            order by last_heartbeat_at desc nulls last
            limit 1`,
        ),
        this.dataSource.query<CountRow[]>(
          `select state::text as status, count(*)::int as count
             from public.web_scrape_jobs
            where state in ('queued', 'retrying', 'needs_review')
              and deleted_at is null
            group by state`,
        ),
      ]);
      const jobCounts = new Map(
        candidateRows.map((row) => [row.status, Number(row.count)] as const),
      );
      const heartbeat = heartbeatRows.at(0)?.last_heartbeat_at ?? null;
      return {
        available: true,
        lastHeartbeatAt: heartbeat ? heartbeat.toISOString() : null,
        candidateQueueDepth: (jobCounts.get("queued") ?? 0) + (jobCounts.get("retrying") ?? 0),
        promotionQueueDepth: jobCounts.get("needs_review") ?? 0,
      };
    } catch {
      return {
        available: false,
        lastHeartbeatAt: null,
        candidateQueueDepth: 0,
        promotionQueueDepth: 0,
      };
    }
  }
}
