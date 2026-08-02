import "server-only";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { BulkAction, ScrapeOperation, ScrapeRunTrigger } from "./job-types";
import type { ClaimedScrapeRun } from "./worker-types";
export type { ScrapeJobRepository } from "./job-repository";
export { createScrapeJobRepository } from "./job-repository";

export type ScrapeConfigCreateInput = {
  name: string;
  operation: ScrapeOperation;
  seedUrls: string[];
  allowedDomains: string[];
  targetAgentId: string;
  [key: string]: unknown;
};

export interface WebScrapeRepository {
  createConfig(input: {
    actorId: string;
    institutionId: string;
    config: ScrapeConfigCreateInput;
  }): Promise<string>;
  enqueueRun(input: {
    actorId: string;
    institutionId: string;
    configId: string;
    trigger: ScrapeRunTrigger;
    selectedUrls?: string[];
    parentRunId?: string;
  }): Promise<string>;
  cancelRun(input: {
    actorId: string;
    institutionId: string;
    runId: string;
  }): Promise<void>;
  updateConfigState(input: {
    configId: string;
    actorId: string;
    institutionId: string;
    state: "active" | "paused" | "disabled";
  }): Promise<void>;
  createBulkOperation(input: {
    actorId: string;
    institutionId: string;
    action: BulkAction;
    revisionIds: string[];
    idempotencyKey: string;
  }): Promise<string>;
  recordHeartbeat(workerId: string): Promise<void>;
  claimRun(workerId: string, leaseSeconds: number): Promise<ClaimedScrapeRun | null>;
  claimDueConfigs(workerId: string, leaseSeconds: number): Promise<Array<Record<string, unknown>>>;
  renewLease(runId: string, workerId: string, leaseSeconds: number): Promise<boolean>;
  claimBulkOperation(workerId: string, leaseSeconds: number): Promise<{ id: string; action: string; institutionId: string } | null>;
  getBulkItems(operationId: string): Promise<Array<{ id: string; revisionId: string; institutionId: string }>>;
  transitionRevision(input: { revisionId: string; workerId: string; expectedState: string; nextState: string }): Promise<void>;
  updateBulkItemState(input: { operationId: string; itemId: string; state: "succeeded" | "failed" }): Promise<void>;
  updateBulkProgress(operationId: string): Promise<void>;
  deferRun(input: {
    runId: string;
    workerId: string;
    code: string;
    summary: string;
    delaySeconds: number;
    clearFirecrawlJobId: boolean;
  }): Promise<boolean>;
  failRun(input: {
    runId: string;
    workerId: string;
    code: string;
    summary: string;
  }): Promise<boolean>;
}

const uuid = z.uuid();

export function createWebScrapeRepository(): WebScrapeRepository {
  const db = createAdminSupabase();
  return {
    async createConfig(input) {
      const config = input.config as unknown as Record<string, unknown>;
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)("create_web_scrape_config", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        payload: config as never,
      });
      if (result.error || !result.data) {
        throw new Error((result.error as { message?: string } | null)?.message ?? "Scrape configuration was not created.");
      }
      return uuid.parse(result.data);
    },
    async enqueueRun(input) {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)("enqueue_web_scrape_run", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        config_id: uuid.parse(input.configId),
        run_trigger: input.trigger,
        selected_urls: input.selectedUrls ?? null,
        requested_parent_run_id: input.parentRunId ? uuid.parse(input.parentRunId) : undefined,
      });
      if (result.error || !result.data) throw new Error((result.error as { message?: string } | null)?.message ?? "Run was not queued.");
      return uuid.parse(result.data);
    },
    async cancelRun(input) {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "cancel_web_scrape_run",
        { run_id: uuid.parse(input.runId), actor_id: uuid.parse(input.actorId) },
      );
      if (result.error) throw new Error("Run cancellation failed.");
    },
    async updateConfigState(input) {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "update_web_scrape_config_state",
        { config_id: uuid.parse(input.configId), new_state: input.state },
      );
      if (result.error) throw new Error("Config state update failed.");
    },
    async createBulkOperation(input) {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)("create_web_scrape_bulk_operation", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        requested_action: input.action,
        revision_ids: input.revisionIds.map((id) => uuid.parse(id)),
        request_id: uuid.parse(input.idempotencyKey),
      });
      if (result.error || !result.data) throw new Error((result.error as { message?: string } | null)?.message ?? "Bulk action was not created.");
      return uuid.parse(result.data);
    },
    async recordHeartbeat(workerId: string) {
      const workers = db.from("web_scrape_workers" as never) as unknown as {
        upsert: (row: { worker_id: string; last_heartbeat_at: string }, options: { onConflict: string }) => Promise<{ error: unknown }>;
      };
      const result = await workers.upsert(
        { worker_id: workerId, last_heartbeat_at: new Date().toISOString() },
        { onConflict: "worker_id" },
      );
      if (result.error) throw result.error;
    },
    async claimRun(workerId: string, leaseSeconds: number): Promise<ClaimedScrapeRun | null> {
      // The legacy configuration-owned claim RPC was dropped by the cleanup
      // migration; the job control plane claims attempts instead.
      void workerId;
      void leaseSeconds;
      throw new Error("WEB_SCRAPE_LEGACY_RUN_CLAIM_REMOVED");
    },
    async claimDueConfigs(workerId: string, leaseSeconds: number): Promise<Array<Record<string, unknown>>> {
      void workerId;
      void leaseSeconds;
      return [];
    },
    async renewLease(runId: string, workerId: string, leaseSeconds: number): Promise<boolean> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
        "renew_web_scrape_run_lease",
        { run_id: runId, worker_id: workerId, lease_seconds: leaseSeconds },
      );
      if (result.error) throw result.error;
      return (result.data as boolean) ?? false;
    },
    async claimBulkOperation(workerId: string, leaseSeconds: number): Promise<{ id: string; action: string; institutionId: string } | null> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
        "claim_web_scrape_bulk_operation",
        { worker_id: workerId, lease_seconds: leaseSeconds },
      );
      if (result.error) throw result.error;
      const rows = result.data as Array<Record<string, unknown>> | undefined;
      if (!rows || !rows.length) return null;
      return { id: rows[0].id as string, action: rows[0].action as string, institutionId: rows[0].institution_id as string };
    },
    async getBulkItems(operationId: string): Promise<Array<{ id: string; revisionId: string; institutionId: string }>> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
        "get_web_scrape_bulk_items",
        { operation_id: operationId },
      );
      if (result.error) throw result.error;
      return (result.data as Array<{ id: string; revision_id: string; institution_id: string }> ?? []).map((row) => ({
        id: row.id, revisionId: row.revision_id, institutionId: row.institution_id,
      }));
    },
    async transitionRevision(input: { revisionId: string; workerId: string; expectedState: string; nextState: string }): Promise<void> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "transition_web_scrape_revision",
        {
          revision_id: input.revisionId,
          expected_state: input.expectedState,
          next_state: input.nextState,
          worker_id: input.workerId,
        },
      );
      if (result.error) throw result.error;
    },
    async updateBulkItemState(input: { operationId: string; itemId: string; state: "succeeded" | "failed" }): Promise<void> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "update_web_scrape_bulk_item",
        { operation_id: input.operationId, item_id: input.itemId, item_state: input.state },
      );
      if (result.error) throw result.error;
    },
    async updateBulkProgress(operationId: string): Promise<void> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "update_web_scrape_bulk_progress",
        { operation_id: operationId },
      );
      if (result.error) throw result.error;
    },
    async deferRun(input) {
      const availableAt = new Date(Date.now() + input.delaySeconds * 1000).toISOString();
      const fields: Record<string, unknown> = {
        state: "queued",
        available_at: availableAt,
        failure_code: input.code,
        failure_summary: input.summary.slice(0, 500),
        lease_owner: null,
        lease_expires_at: null,
        heartbeat_at: null,
      };
      if (input.clearFirecrawlJobId) {
        fields.firecrawl_job_id = null;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await (db.from("web_scrape_runs") as any)
        .update(fields)
        .eq("id", input.runId)
        .eq("lease_owner", input.workerId)
        .select("id")
        .maybeSingle();
      return Boolean(result.data) && !result.error;
    },
    async failRun(input) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await (db.from("web_scrape_runs") as any)
        .update({
          state: "failed",
          failure_code: input.code,
          failure_summary: input.summary.slice(0, 500),
          completed_at: new Date().toISOString(),
          lease_owner: null,
          lease_expires_at: null,
          heartbeat_at: null,
        })
        .eq("id", input.runId)
        .eq("lease_owner", input.workerId)
        .select("id")
        .maybeSingle();
      return Boolean(result.data) && !result.error;
    },
  };
}
