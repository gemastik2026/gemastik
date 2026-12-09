import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import type { KnowledgeAuthorizationContext } from "@/lib/knowledge/context";
import type { BulkAction, ScrapeOperation, ScrapeRunTrigger } from "./job-types";
import type { ClaimedScrapeRun } from "./worker-types";
export type { ScrapeJobRepository } from "./job-repository";
export { createScrapeJobRepository } from "./job-repository";

type WebScrapeRunUpdate = Database["public"]["Tables"]["web_scrape_runs"]["Update"];

/** Supabase surfaces Postgres errors as plain objects. Coerce them into an
 * Error so callers (and the retry classifier) always receive a throwable. */
function toRepositoryError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  if (
    typeof value === "object" &&
    value !== null &&
    "message" in value &&
    typeof value.message === "string"
  ) {
    return new Error(value.message);
  }
  return new Error("WEB_SCRAPE_REPOSITORY_ERROR");
}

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
    context: KnowledgeAuthorizationContext;
    config: ScrapeConfigCreateInput;
  }): Promise<string>;
  enqueueRun(input: {
    context: KnowledgeAuthorizationContext;
    configId: string;
    trigger: ScrapeRunTrigger;
    selectedUrls?: string[];
    parentRunId?: string;
  }): Promise<string>;
  cancelRun(input: { context: KnowledgeAuthorizationContext; runId: string }): Promise<void>;
  updateConfigState(input: {
    configId: string;
    context: KnowledgeAuthorizationContext;
    state: "active" | "paused" | "disabled";
  }): Promise<void>;
  createBulkOperation(input: {
    context: KnowledgeAuthorizationContext;
    action: BulkAction;
    revisionIds: string[];
    idempotencyKey: string;
  }): Promise<string>;
  recordHeartbeat(workerId: string): Promise<void>;
  claimRun(workerId: string, leaseSeconds: number): Promise<ClaimedScrapeRun | null>;
  claimDueConfigs(workerId: string, leaseSeconds: number): Promise<Array<Record<string, unknown>>>;
  renewLease(runId: string, workerId: string, leaseSeconds: number): Promise<boolean>;
  claimBulkOperation(
    workerId: string,
    leaseSeconds: number,
  ): Promise<{ id: string; action: string; spaceId: string } | null>;
  getBulkItems(
    operationId: string,
  ): Promise<Array<{ id: string; revisionId: string; spaceId: string }>>;
  transitionRevision(input: {
    revisionId: string;
    workerId: string;
    expectedState: string;
    nextState: string;
  }): Promise<void>;
  updateBulkItemState(input: {
    operationId: string;
    itemId: string;
    state: "succeeded" | "failed";
  }): Promise<void>;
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

export function createWebScrapeRepository(): WebScrapeRepository {
  const db = createAdminSupabase();

  async function platformSpaceId(): Promise<string> {
    const { data, error } = await db
      .from("knowledge_spaces")
      .select("id")
      .eq("owner_scope", "platform")
      .is("institution_id", null)
      .maybeSingle();
    if (error || !data) throw error ?? new Error("PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND");
    return data.id;
  }

  return {
    createConfig(input) {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_CONFIG_REMOVED"));
    },
    enqueueRun(input) {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_CONFIG_REMOVED"));
    },
    cancelRun(input) {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_CONFIG_REMOVED"));
    },
    updateConfigState(input) {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_CONFIG_REMOVED"));
    },
    createBulkOperation(input) {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_BULK_REMOVED"));
    },
    async recordHeartbeat(workerId: string) {
      const spaceId = await platformSpaceId();
      const workers = db.from("web_scrape_workers" as never) as unknown as {
        upsert: (
          row: { worker_id: string; knowledge_space_id: string; last_heartbeat_at: string },
          options: { onConflict: string },
        ) => Promise<{ error: unknown }>;
      };
      const result = await workers.upsert(
        {
          worker_id: workerId,
          knowledge_space_id: spaceId,
          last_heartbeat_at: new Date().toISOString(),
        },
        { onConflict: "worker_id,knowledge_space_id" },
      );
      if (result.error) throw toRepositoryError(result.error);
    },
    claimRun(workerId: string, leaseSeconds: number): Promise<ClaimedScrapeRun | null> {
      // The legacy configuration-owned claim RPC was dropped by the cleanup
      // migration; the job control plane claims attempts instead.
      void workerId;
      void leaseSeconds;
      return Promise.reject(new Error("WEB_SCRAPE_LEGACY_RUN_CLAIM_REMOVED"));
    },
    claimDueConfigs(
      workerId: string,
      leaseSeconds: number,
    ): Promise<Array<Record<string, unknown>>> {
      void workerId;
      void leaseSeconds;
      return Promise.resolve([]);
    },
    async renewLease(runId: string, workerId: string, leaseSeconds: number): Promise<boolean> {
      const result = await (
        db.rpc as unknown as (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: unknown }>
      )("renew_web_scrape_attempt_lease", {
        attempt_id: runId,
        worker_id: workerId,
        lease_seconds: leaseSeconds,
      });
      if (result.error) throw toRepositoryError(result.error);
      return result.data !== null && result.data !== undefined;
    },
    claimBulkOperation(
      workerId: string,
      leaseSeconds: number,
    ): Promise<{ id: string; action: string; spaceId: string } | null> {
      void workerId;
      void leaseSeconds;
      return Promise.reject(new Error("WEB_SCRAPE_BULK_REMOVED"));
    },
    getBulkItems(
      operationId: string,
    ): Promise<Array<{ id: string; revisionId: string; spaceId: string }>> {
      void operationId;
      return Promise.reject(new Error("WEB_SCRAPE_BULK_REMOVED"));
    },
    async transitionRevision(input: {
      revisionId: string;
      workerId: string;
      expectedState: string;
      nextState: string;
    }): Promise<void> {
      const result = await (
        db.rpc as unknown as (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ error: unknown }>
      )("transition_web_scrape_result", {
        result_id: input.revisionId,
        expected_state: input.expectedState,
        next_state: input.nextState,
        worker_id: input.workerId,
      });
      if (result.error) throw toRepositoryError(result.error);
    },
    updateBulkItemState(input: {
      operationId: string;
      itemId: string;
      state: "succeeded" | "failed";
    }): Promise<void> {
      void input;
      return Promise.reject(new Error("WEB_SCRAPE_BULK_REMOVED"));
    },
    updateBulkProgress(operationId: string): Promise<void> {
      void operationId;
      return Promise.reject(new Error("WEB_SCRAPE_BULK_REMOVED"));
    },
    async deferRun(input) {
      const availableAt = new Date(Date.now() + input.delaySeconds * 1000).toISOString();
      const fields: WebScrapeRunUpdate = {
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
      const result = await db
        .from("web_scrape_runs")
        .update(fields)
        .eq("id", input.runId)
        .eq("lease_owner", input.workerId)
        .select("id")
        .maybeSingle();
      return Boolean(result.data) && !result.error;
    },
    async failRun(input) {
      const fields: WebScrapeRunUpdate = {
        state: "failed",
        failure_code: input.code,
        failure_summary: input.summary.slice(0, 500),
        completed_at: new Date().toISOString(),
        lease_owner: null,
        lease_expires_at: null,
        heartbeat_at: null,
      };
      const result = await db
        .from("web_scrape_runs")
        .update(fields)
        .eq("id", input.runId)
        .eq("lease_owner", input.workerId)
        .select("id")
        .maybeSingle();
      return Boolean(result.data) && !result.error;
    },
  };
}
