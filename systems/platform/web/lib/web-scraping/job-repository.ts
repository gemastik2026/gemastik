import "server-only";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { KnowledgeAuthorizationContext } from "@/lib/knowledge/context";
import type { ScrapeJobRequest } from "./job-schema";

const uuid = z.uuid();

type RpcError = { message?: string; hint?: string; code?: string };
type RpcResult = { data: unknown; error: RpcError | null };

function rpcCode(error: RpcError | undefined): string {
  if (!error) return "WEB_SCRAPE_RPC_FAILED";
  for (const candidate of [error.message, error.hint, error.code]) {
    const value = typeof candidate === "string" && candidate.length > 0 ? candidate : "";
    if (
      value === "institution admin required" ||
      value.startsWith("WEB_SCRAPE_") ||
      value.startsWith("IDEMPOTENCY_") ||
      value.startsWith("URL_")
    ) {
      return value;
    }
  }
  return "WEB_SCRAPE_RPC_FAILED";
}

function rpcError(error: RpcError | undefined): never {
  throw new Error(rpcCode(error));
}

export type ScrapeJobRepository = {
  createJob(input: {
    context: KnowledgeAuthorizationContext;
    payload: ScrapeJobRequest;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestReview(input: {
    context: KnowledgeAuthorizationContext;
    jobId: string;
    decisions: Array<{ resultId: string; decision: "approve" | "reject"; checksum?: string }>;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestRetry(input: {
    context: KnowledgeAuthorizationContext;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestCancel(input: {
    context: KnowledgeAuthorizationContext;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  failJob(input: {
    context: KnowledgeAuthorizationContext;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  deleteJob(input: {
    context: KnowledgeAuthorizationContext;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  createJobsFromMapSelections(input: {
    context: KnowledgeAuthorizationContext;
    parentJobId: string;
    targets: string[];
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<{ jobs: Array<{ id: string; sourceUrl: string; href: string }> }>;
};

export function createScrapeJobRepository(): ScrapeJobRepository {
  const db = createAdminSupabase();
  const rpc = (name: string, args: Record<string, unknown>) =>
    (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(
      name,
      args,
    );

  async function rpcId(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await rpc(name, args);
    if (result.error || !result.data) rpcError(result.error as RpcError | undefined);
    return uuid.parse(result.data);
  }

  async function rpcRows(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> {
    const result = await rpc(name, args);
    if (result.error || !Array.isArray(result.data)) rpcError(result.error as RpcError | undefined);
    return result.data as Array<Record<string, unknown>>;
  }

  function contextRpcArgs(context: KnowledgeAuthorizationContext) {
    return {
      p_actor_id: uuid.parse(context.actorId),
      p_portal: context.portal,
      p_context_institution_id: context.contextInstitutionId,
      p_context_institution_slug: context.contextInstitutionSlug,
    };
  }

  return {
    async createJob(input) {
      return rpcId("create_web_scrape_job", {
        ...contextRpcArgs(input.context),
        p_payload: input.payload,
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async requestReview(input) {
      return rpcId("request_web_scrape_review", {
        ...contextRpcArgs(input.context),
        p_job_id: uuid.parse(input.jobId),
        p_decisions: input.decisions.map(({ resultId, decision, checksum }) => ({
          result_id: uuid.parse(resultId),
          next_state: decision === "approve" ? "indexing" : "rejected",
          expected_checksum: checksum ?? null,
        })),
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async requestRetry(input) {
      return rpcId("request_web_scrape_retry", {
        ...contextRpcArgs(input.context),
        p_job_id: uuid.parse(input.jobId),
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async requestCancel(input) {
      return rpcId("request_web_scrape_cancel", {
        ...contextRpcArgs(input.context),
        p_job_id: uuid.parse(input.jobId),
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async failJob(input) {
      return rpcId("fail_web_scrape_job", {
        ...contextRpcArgs(input.context),
        p_job_id: uuid.parse(input.jobId),
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async deleteJob(input) {
      return rpcId("delete_web_scrape_job", {
        ...contextRpcArgs(input.context),
        p_job_id: uuid.parse(input.jobId),
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
    },
    async createJobsFromMapSelections(input) {
      const rows = await rpcRows("create_web_scrape_jobs_from_map_selections", {
        ...contextRpcArgs(input.context),
        p_parent_job_id: uuid.parse(input.parentJobId),
        p_targets: [...new Set(input.targets)],
        p_key: uuid.parse(input.idempotencyKey),
        p_checksum: input.requestChecksum,
      });
      const hrefBase =
        input.context.portal === "platform"
          ? "/platform/knowledge"
          : `/workspace/${String(input.context.contextInstitutionSlug)}/knowledge`;
      return {
        jobs: rows.map((row) => ({
          id: row.job_id as string,
          sourceUrl: row.source_url as string,
          href: `${hrefBase}/web-scraping/jobs/${String(row.job_id)}`,
        })),
      };
    },
  };
}
