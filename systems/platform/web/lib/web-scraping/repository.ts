import "server-only";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { scrapeConfigCreateSchema } from "./schema";
import type { BulkAction, ScrapeConfigCreateInput, ScrapeOperation, ScrapeRunTrigger } from "./types";
import type { ClaimedScrapeRun } from "./worker-types";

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

function configSnapshot(row: Record<string, unknown>): Record<string, unknown> {
  const snapshot = row.config_snapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("Claimed scrape run is missing its configuration snapshot.");
  }
  return snapshot as Record<string, unknown>;
}

function stringArray(snapshot: Record<string, unknown>, key: string): string[] {
  const value = snapshot[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Claimed scrape run has an invalid ${key} configuration.`);
  }
  return value;
}

function nullableNumber(snapshot: Record<string, unknown>, key: string): number | null {
  const value = snapshot[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Claimed scrape run has an invalid ${key} configuration.`);
  }
  return value;
}

function requiredNumber(snapshot: Record<string, unknown>, key: string): number {
  const value = nullableNumber(snapshot, key);
  if (value === null) throw new Error(`Claimed scrape run is missing its ${key} configuration.`);
  return value;
}

export function createWebScrapeRepository(): WebScrapeRepository {
  const db = createAdminSupabase();
  return {
    async createConfig(input) {
      const config = scrapeConfigCreateSchema.parse(input.config);
      const result = await db.rpc("create_web_scrape_config", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        payload: config,
      });
      if (result.error || !result.data) {
        throw new Error(result.error?.message ?? "Scrape configuration was not created.");
      }
      return uuid.parse(result.data);
    },
    async enqueueRun(input) {
      const result = await db.rpc("enqueue_web_scrape_run", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        config_id: uuid.parse(input.configId),
        run_trigger: input.trigger,
        selected_urls: input.selectedUrls ?? null,
        requested_parent_run_id: input.parentRunId ? uuid.parse(input.parentRunId) : undefined,
      });
      if (result.error || !result.data) throw new Error(result.error?.message ?? "Run was not queued.");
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
      const result = await db.rpc("create_web_scrape_bulk_operation", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        requested_action: input.action,
        revision_ids: input.revisionIds.map((id) => uuid.parse(id)),
        request_id: uuid.parse(input.idempotencyKey),
      });
      if (result.error || !result.data) throw new Error(result.error?.message ?? "Bulk action was not created.");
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
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
        "claim_web_scrape_run",
        { worker_id: workerId, lease_seconds: leaseSeconds },
      );
      if (result.error) throw result.error;
      const rows = result.data as Array<Record<string, unknown>> | undefined;
      if (!rows || !rows.length) return null;
      const row = rows[0];
      // claim_web_scrape_run returns a web_scrape_runs row. The immutable
      // configuration used by the worker is deliberately stored in its
      // config_snapshot, rather than duplicated as columns on that table.
      const snapshot = configSnapshot(row);
      return {
        id: uuid.parse(row.id as string),
        institutionId: uuid.parse(row.institution_id as string),
        configId: uuid.parse(row.config_id as string),
        targetAgentId: uuid.parse(snapshot.target_agent_id),
        operation: row.operation as ScrapeOperation,
        // A Map selection is persisted as input_urls. Its derived
        // batch-scrape run must use that immutable selection, never the Map
        // seed URL from the configuration snapshot.
        seedUrls: row.operation === "batch_scrape" && Array.isArray(row.input_urls)
          ? row.input_urls as string[]
          : stringArray(snapshot, "seed_urls"),
        inputUrls: (row.input_urls as string[]) ?? null,
        allowedDomains: stringArray(snapshot, "allowed_domains"),
        includePaths: stringArray(snapshot, "include_paths"),
        excludePaths: stringArray(snapshot, "exclude_paths"),
        maxPages: nullableNumber(snapshot, "max_pages"),
        maxDepth: nullableNumber(snapshot, "max_depth"),
        maxItems: nullableNumber(snapshot, "max_items"),
        maxDocumentBytes: requiredNumber(snapshot, "max_document_bytes"),
        oldestContentDate: typeof snapshot.oldest_content_date === "string" ? snapshot.oldest_content_date : null,
        assetTypes: stringArray(snapshot, "asset_types"),
        noiseSelectors: stringArray(snapshot, "noise_selectors"),
        candidateRetentionDays: requiredNumber(snapshot, "candidate_retention_days"),
        firecrawlJobId: (row.firecrawl_job_id as string) ?? null,
        cancelRequestedAt: (row.cancel_requested_at as string) ?? null,
        attempt: (row.attempt as number) ?? 1,
        maxAttempts: (row.max_attempts as number) ?? 3,
      };
    },
    async claimDueConfigs(workerId: string, leaseSeconds: number): Promise<Array<Record<string, unknown>>> {
      const result = await (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
        "claim_due_web_scrape_configs",
        { worker_id: workerId, lease_seconds: leaseSeconds },
      );
      if (result.error) throw result.error;
      return (result.data as Array<Record<string, unknown>>) ?? [];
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
