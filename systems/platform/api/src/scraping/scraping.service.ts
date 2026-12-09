import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../common/errors";

export type ScrapeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

type CreateBody = {
  operation?: string;
  sourceUrl?: string;
  options?: unknown;
};

function checksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

@Injectable()
export class ScrapingService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private async spaceId(scope: ScrapeScope): Promise<string> {
    const rows =
      scope.portal === "workspace"
        ? await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces
              where owner_scope = 'institution' and institution_id = $1`,
            [scope.institutionId],
          )
        : await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces where owner_scope = 'platform' limit 1`,
          );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SPACE_NOT_FOUND");
    return rows[0].id;
  }

  async list(
    scope: ScrapeScope,
    query: {
      operation?: string;
      state?: string;
      search?: string;
      limit?: number;
    },
  ) {
    const spaceId = await this.spaceId(scope);
    const limit = Math.min(Math.max(Number(query.limit ?? 25) || 25, 1), 100);
    return this.dataSource.query(
      `select id, operation::text as operation, source_url, state::text as state,
              counts, attempt_count, last_error_code, last_error_summary,
              state_changed_at, created_at, updated_at
         from public.web_scrape_jobs
        where knowledge_space_id = $1
          and deleted_at is null
          and ($2::text is null or operation::text = $2)
          and ($3::text is null or state::text = $3)
          and ($4::text is null or source_url ilike '%' || $4 || '%')
        order by created_at desc
        limit $5`,
      [
        spaceId,
        query.operation ?? null,
        query.state ?? null,
        query.search ?? null,
        limit,
      ],
    );
  }

  async get(scope: ScrapeScope, jobId: string) {
    const spaceId = await this.spaceId(scope);
    const [job] = await this.dataSource.query(
      `select id, operation::text as operation, source_url, state::text as state,
              counts, attempt_count, last_error_code, last_error_summary,
              state_changed_at, created_at, updated_at
         from public.web_scrape_jobs
        where id = $1 and knowledge_space_id = $2 and deleted_at is null`,
      [jobId, spaceId],
    );
    if (!job) throw new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");
    const results = await this.dataSource.query(
      `select id, canonical_url, final_url, media_type, title, state::text as state,
              result_kind::text as result_kind, failure_code, created_at
         from public.web_scrape_item_revisions
        where job_id = $1 and knowledge_space_id = $2
        order by created_at desc
        limit 100`,
      [jobId, spaceId],
    );
    return { job, results };
  }

  async create(scope: ScrapeScope, body: unknown, key: string) {
    if (!body || typeof body !== "object") {
      throw new AppError(400, "WEB_SCRAPE_PAYLOAD_INVALID");
    }
    const payload = body as CreateBody;
    if (
      !["scrape", "crawl", "map"].includes(payload.operation ?? "") ||
      typeof payload.sourceUrl !== "string" ||
      !/^https?:\/\//i.test(payload.sourceUrl)
    ) {
      throw new AppError(400, "WEB_SCRAPE_PAYLOAD_INVALID");
    }
    try {
      const rows = await this.dataSource.query<Array<{ create_web_scrape_job: string }>>(
        `select public.create_web_scrape_job(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::jsonb, $6::uuid, $7::text
         ) as create_web_scrape_job`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          JSON.stringify(payload),
          key,
          checksum(payload),
        ],
      );
      return this.get(scope, rows[0].create_web_scrape_job);
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async cancel(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation(
      "public.request_web_scrape_cancel",
      scope,
      jobId,
      key,
    );
  }

  async retry(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation(
      "public.request_web_scrape_retry",
      scope,
      jobId,
      key,
    );
  }

  async fail(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation(
      "public.fail_web_scrape_job",
      scope,
      jobId,
      key,
    );
  }

  async remove(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation(
      "public.delete_web_scrape_job",
      scope,
      jobId,
      key,
    );
  }

  private async simpleMutation(
    fn: string,
    scope: ScrapeScope,
    jobId: string,
    key: string,
  ) {
    try {
      await this.dataSource.query(
        `select ${fn}($1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid, $7::text)`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          jobId,
          key,
          checksum({ jobId }),
        ],
      );
      return { ok: true };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async review(scope: ScrapeScope, jobId: string, body: unknown, key: string) {
    const decisions = (body as { decisions?: Array<{ resultId: string; decision: string }> })
      ?.decisions;
    if (!Array.isArray(decisions) || decisions.length === 0) {
      throw new AppError(400, "WEB_SCRAPE_REVIEW_BATCH_INVALID");
    }
    const mapped = decisions.map((decision) => ({
      result_id: decision.resultId,
      next_state: decision.decision === "approve" ? "indexing" : "rejected",
    }));
    try {
      await this.dataSource.query(
        `select public.request_web_scrape_review(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::jsonb, $7::uuid, $8::text
         )`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          jobId,
          JSON.stringify(mapped),
          key,
          checksum(mapped),
        ],
      );
      return { ok: true };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async selections(scope: ScrapeScope, jobId: string, body: unknown, key: string) {
    const resultIds = (body as { resultIds?: string[] })?.resultIds;
    if (!Array.isArray(resultIds) || resultIds.length === 0) {
      throw new AppError(400, "WEB_SCRAPE_MAP_SELECTION_INVALID");
    }
    const spaceId = await this.spaceId(scope);
    const rows = await this.dataSource.query<Array<{ canonical_url: string }>>(
      `select canonical_url from public.web_scrape_item_revisions
        where job_id = $1 and knowledge_space_id = $2 and id = any($3::uuid[])`,
      [jobId, spaceId, resultIds],
    );
    const targets = rows.map((row) => row.canonical_url);
    if (targets.length !== resultIds.length) {
      throw new AppError(400, "WEB_SCRAPE_MAP_SELECTION_INVALID");
    }
    try {
      const created = await this.dataSource.query(
        `select * from public.create_web_scrape_jobs_from_map_selections(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::text[], $7::uuid, $8::text
         )`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          jobId,
          targets,
          key,
          checksum(targets),
        ],
      );
      return { jobs: created };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  private mapError(error: unknown): AppError {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("IDEMPOTENCY_CONFLICT")) {
      return new AppError(409, "WEB_SCRAPE_IDEMPOTENCY_CONFLICT");
    }
    if (message.includes("NOT_FOUND")) {
      return new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");
    }
    if (message.includes("PAYLOAD_INVALID")) {
      return new AppError(400, "WEB_SCRAPE_PAYLOAD_INVALID");
    }
    if (message.includes("STATE_INVALID")) {
      return new AppError(409, "WEB_SCRAPE_STATE_INVALID");
    }
    if (message.includes("REVIEW_")) {
      return new AppError(400, "WEB_SCRAPE_REVIEW_INVALID");
    }
    if (message.includes("MAP_SELECTION")) {
      return new AppError(400, "WEB_SCRAPE_MAP_SELECTION_INVALID");
    }
    return new AppError(500, "WEB_SCRAPE_RPC_FAILED");
  }
}
