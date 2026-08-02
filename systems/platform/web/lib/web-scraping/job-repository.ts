import "server-only";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { ScrapeJobRequest } from "./job-schema";

const uuid = z.uuid();

type RpcError = { message?: string; hint?: string; code?: string };
type RpcResult = { data: unknown; error: RpcError | null };

function rpcCode(error: RpcError | undefined): string {
  if (!error) return "WEB_SCRAPE_RPC_FAILED";
  for (const candidate of [error.message, error.hint, error.code]) {
    const value = typeof candidate === "string" && candidate.length > 0 ? candidate : "";
    if (
      value === "institution admin required"
      || value.startsWith("WEB_SCRAPE_")
      || value.startsWith("IDEMPOTENCY_")
      || value.startsWith("URL_")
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
    actorId: string;
    institutionId: string;
    payload: ScrapeJobRequest;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestReview(input: {
    actorId: string;
    institutionId: string;
    jobId: string;
    decisions: Array<{ resultId: string; decision: "approve" | "reject" }>;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestRetry(input: {
    actorId: string;
    institutionId: string;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  requestCancel(input: {
    actorId: string;
    institutionId: string;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  failJob(input: {
    actorId: string;
    institutionId: string;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  deleteJob(input: {
    actorId: string;
    institutionId: string;
    jobId: string;
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<string>;
  createJobsFromMapSelections(input: {
    institutionId: string;
    actorId: string;
    parentJobId: string;
    targets: string[];
    idempotencyKey: string;
    requestChecksum: string;
  }): Promise<{ jobs: Array<{ id: string; sourceUrl: string; href: string }> }>;
};

export function createScrapeJobRepository(): ScrapeJobRepository {
  const db = createAdminSupabase();
  const rpc = (name: string, args: Record<string, unknown>) =>
    (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(name, args);

  async function rpcId(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await rpc(name, args);
    if (result.error || !result.data) rpcError(result.error as RpcError | undefined);
    return uuid.parse(result.data as string);
  }

  async function rpcRows(name: string, args: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const result = await rpc(name, args);
    if (result.error || !Array.isArray(result.data)) rpcError(result.error as RpcError | undefined);
    return result.data as Array<Record<string, unknown>>;
  }

  return {
    async createJob(input) {
      return rpcId("create_web_scrape_job", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        payload: input.payload,
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async requestReview(input) {
      return rpcId("request_web_scrape_review", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        job_id: uuid.parse(input.jobId),
        decisions: input.decisions.map(({ resultId, decision }) => ({
          result_id: uuid.parse(resultId),
          next_state: decision === "approve" ? "indexing" : "rejected",
        })),
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async requestRetry(input) {
      return rpcId("request_web_scrape_retry", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        job_id: uuid.parse(input.jobId),
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async requestCancel(input) {
      return rpcId("request_web_scrape_cancel", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        job_id: uuid.parse(input.jobId),
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async failJob(input) {
      return rpcId("fail_web_scrape_job", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        job_id: uuid.parse(input.jobId),
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async deleteJob(input) {
      return rpcId("delete_web_scrape_job", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        job_id: uuid.parse(input.jobId),
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
    },
    async createJobsFromMapSelections(input) {
      const institutionId = uuid.parse(input.institutionId);
      const { data: institution } = await db.from("institutions").select("slug").eq("id", institutionId).single();
      const slug = institution?.slug ?? input.institutionId;
      const rows = await rpcRows("create_web_scrape_jobs_from_map_selections", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: institutionId,
        parent_job_id: uuid.parse(input.parentJobId),
        targets: [...new Set(input.targets)],
        idempotency_key: uuid.parse(input.idempotencyKey),
        request_checksum: input.requestChecksum,
      });
      return {
        jobs: rows.map((row) => ({
          id: row.job_id as string,
          sourceUrl: row.source_url as string,
          href: `/workspace/${slug}/knowledge/web-scraping/jobs/${row.job_id}`,
        })),
      };
    },
  };
}
