import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AppError } from "../common/errors";
import {
  effectivePage,
  isNumberedPageQuery,
  numberedPage,
  numberedPageOffset,
  parsePageWindow,
} from "../common/pagination";

export type ScrapeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

export type ScrapeCollectionQuery = {
  owner?: string;
  operation?: string;
  state?: string;
  search?: string;
  cursor?: string;
  limit?: string;
  mode?: string;
  page?: string;
  pageSize?: string;
  resultsPage?: string;
  discoveriesPage?: string;
  attemptsPage?: string;
};

const SCRAPE_JOB_STATES = [
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
] as const;

const SCRAPE_JOB_OPERATIONS = ["scrape", "crawl", "map"] as const;

const ownerParameter = z.union([z.literal("all"), z.literal("platform"), z.uuid()]);

type OwnerFilter =
  { kind: "all" } | { kind: "platform" } | { kind: "institution"; institutionId: string };

type SqlFilter = { sql: string; params: unknown[] };

type ScrapeJobRow = {
  id: string;
  knowledge_space_id: string;
  operation: string;
  source_url: string;
  state: string;
  attempt_count: number;
  counts: unknown;
  last_error_code: string | null;
  last_error_summary: string | null;
  options_purged_at?: Date | null;
  reviewed_at?: Date | null;
  terminal_at?: Date | null;
  state_changed_at?: Date;
  created_at: Date;
  updated_at: Date;
  owner_scope?: string;
  institution_id?: string | null;
  institution_slug?: string | null;
  institution_name?: string | null;
  institution_status?: string | null;
};

type ScrapeJobSummaryRow = Pick<
  ScrapeJobRow,
  | "id"
  | "operation"
  | "source_url"
  | "state"
  | "counts"
  | "attempt_count"
  | "last_error_code"
  | "last_error_summary"
  | "created_at"
  | "updated_at"
> & { state_changed_at: Date };

type ScrapeResultRow = {
  id: string;
  canonical_url: string;
  final_url: string | null;
  media_type: string | null;
  title: string | null;
  state: string;
  result_kind: string;
  failure_code: string | null;
  created_at: Date;
};

type ScrapeAttemptRow = {
  id: string;
  attempt: number;
  state: string;
  counts: unknown;
  failure_code: string | null;
  failure_summary: string | null;
  started_at: Date;
  completed_at: Date | null;
};

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function stringParameter(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

function decodeJobCursor(value: string | undefined) {
  if (!value) return null;
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    const separator = decoded.indexOf("\x00");
    if (separator <= 0) return null;
    const createdAt = decoded.slice(0, separator);
    const id = decoded.slice(separator + 1);
    if (!z.iso.datetime({ offset: true }).safeParse(createdAt).success) {
      return null;
    }
    if (!z.uuid().safeParse(id).success) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

type CreateBody = {
  operation?: string;
  sourceUrl?: string;
  options?: unknown;
};

function checksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export type ScrapeDetailPages = {
  resultsPage?: number;
  discoveriesPage?: number;
  attemptsPage?: number;
  pageSize?: number;
};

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
    const requestedLimit = query.limit ?? 25;
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 25, 1), 100);
    return this.dataSource.query<ScrapeJobRow[]>(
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
      [spaceId, query.operation ?? null, query.state ?? null, query.search ?? null, limit],
    );
  }

  private ownerFilter(scope: ScrapeScope, owner?: string): OwnerFilter {
    if (scope.portal === "workspace") {
      if (!scope.institutionId) throw new AppError(403, "WORKSPACE_REQUIRED");
      return { kind: "institution", institutionId: scope.institutionId };
    }
    const normalized = owner?.trim();
    if (!normalized) return { kind: "all" };
    const parsed = ownerParameter.safeParse(normalized);
    if (!parsed.success || parsed.data === "all") return { kind: "all" };
    if (parsed.data === "platform") return { kind: "platform" };
    return { kind: "institution", institutionId: parsed.data };
  }

  private collectionFilter(
    owner: OwnerFilter,
    query: Pick<ScrapeCollectionQuery, "operation" | "state" | "search">,
  ): SqlFilter {
    const clauses = ["j.deleted_at is null"];
    const params: unknown[] = [];
    const push = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };

    if (owner.kind === "platform") {
      clauses.push("ks.owner_scope = 'platform'");
    } else if (owner.kind === "institution") {
      clauses.push("ks.owner_scope = 'institution'");
      clauses.push(`ks.institution_id = ${push(owner.institutionId)}::uuid`);
    }

    if (query.operation && (SCRAPE_JOB_OPERATIONS as readonly string[]).includes(query.operation)) {
      clauses.push(`j.operation::text = ${push(query.operation)}`);
    }
    if (query.state && (SCRAPE_JOB_STATES as readonly string[]).includes(query.state)) {
      clauses.push(`j.state::text = ${push(query.state)}`);
    }
    if (query.search) {
      clauses.push(`j.source_url ilike ${push(`%${escapeLike(query.search)}%`)}`);
    }

    return { sql: clauses.join(" and "), params };
  }

  async collection(scope: ScrapeScope, query: ScrapeCollectionQuery) {
    const normalizedQuery = {
      operation: stringParameter(query.operation),
      state: stringParameter(query.state),
      search: stringParameter(query.search),
    };
    const filter = this.collectionFilter(
      this.ownerFilter(scope, stringParameter(query.owner)),
      normalizedQuery,
    );

    if (isNumberedPageQuery(query)) {
      const window = parsePageWindow(query);
      const totalRows = await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.web_scrape_jobs j
           join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
          where ${filter.sql}`,
        filter.params,
      );
      const totalRow = totalRows.at(0);
      const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
      const page = effectivePage(window.page, totalItems, window.pageSize);
      const items = await this.dataSource.query<ScrapeJobRow[]>(
        `select j.id, j.knowledge_space_id, j.operation::text as operation,
                j.source_url, j.state::text as state, j.attempt_count, j.counts,
                j.last_error_code, j.last_error_summary, j.options_purged_at,
                j.reviewed_at, j.terminal_at, j.created_at, j.updated_at,
                ks.owner_scope::text as owner_scope, ks.institution_id,
                inst.slug::text as institution_slug, inst.name as institution_name,
                inst.status::text as institution_status
           from public.web_scrape_jobs j
           join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
           left join public.institutions inst on inst.id = ks.institution_id
          where ${filter.sql}
          order by j.created_at desc, j.id desc
          limit $${String(filter.params.length + 1)} offset $${String(filter.params.length + 2)}`,
        [...filter.params, window.pageSize, numberedPageOffset(page, window.pageSize)],
      );
      return numberedPage({
        items,
        page,
        pageSize: window.pageSize,
        totalItems,
      });
    }

    const cursor = decodeJobCursor(stringParameter(query.cursor));
    const requestedLimit = Number.parseInt(stringParameter(query.limit) ?? "", 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;

    const cursorSql = cursor
      ? ` and (j.created_at, j.id) < ($${String(filter.params.length + 1)}::timestamptz, $${String(filter.params.length + 2)}::uuid)`
      : "";
    const cursorParams = cursor ? [cursor.createdAt, cursor.id] : [];
    const limitParameter = `$${String(filter.params.length + cursorParams.length + 1)}`;

    const items = await this.dataSource.query<ScrapeJobRow[]>(
      `select j.id, j.knowledge_space_id, j.operation::text as operation,
              j.source_url, j.state::text as state, j.attempt_count, j.counts,
              j.last_error_code, j.last_error_summary, j.options_purged_at,
              j.reviewed_at, j.terminal_at, j.created_at, j.updated_at,
              ks.owner_scope::text as owner_scope, ks.institution_id,
              inst.slug::text as institution_slug, inst.name as institution_name,
              inst.status::text as institution_status
         from public.web_scrape_jobs j
         join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
         left join public.institutions inst on inst.id = ks.institution_id
        where ${filter.sql}${cursorSql}
        order by j.created_at desc, j.id desc
        limit ${limitParameter}`,
      [...filter.params, ...cursorParams, limit],
    );

    return { items };
  }

  async stateCounts(scope: ScrapeScope, query: ScrapeCollectionQuery) {
    const filter = this.collectionFilter(this.ownerFilter(scope, stringParameter(query.owner)), {});
    const rows = await this.dataSource.query<Array<{ state: string; count: string }>>(
      `select j.state::text as state, count(*)::text as count
         from public.web_scrape_jobs j
         join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
        where ${filter.sql}
        group by j.state`,
      filter.params,
    );
    const counts = Object.fromEntries(SCRAPE_JOB_STATES.map((state) => [state, 0])) as Record<
      (typeof SCRAPE_JOB_STATES)[number],
      number
    >;
    for (const row of rows) {
      if ((SCRAPE_JOB_STATES as readonly string[]).includes(row.state)) {
        counts[row.state as (typeof SCRAPE_JOB_STATES)[number]] = Number.parseInt(row.count, 10);
      }
    }
    return counts;
  }

  async get(scope: ScrapeScope, jobId: string, pages?: ScrapeDetailPages) {
    const spaceId = await this.spaceId(scope);
    const jobs = await this.dataSource.query<ScrapeJobSummaryRow[]>(
      `select id, operation::text as operation, source_url, state::text as state,
              counts, attempt_count, last_error_code, last_error_summary,
              state_changed_at, created_at, updated_at
         from public.web_scrape_jobs
        where id = $1 and knowledge_space_id = $2 and deleted_at is null`,
      [jobId, spaceId],
    );
    const job = jobs.at(0);
    if (!job) throw new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");
    if (!pages) {
      const results = await this.dataSource.query<ScrapeResultRow[]>(
        `select id, canonical_url, final_url, media_type, title, state::text as state,
                result_kind::text as result_kind, failure_code, created_at
           from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2
          order by created_at desc, id desc
          limit 100`,
        [jobId, spaceId],
      );
      return { job, results };
    }
    const pageSize = Math.min(Math.max(pages.pageSize ?? 25, 1), 100);

    const loadPage = async (kind: "content" | "discovery", requestedPage: number) => {
      const totalRows = await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2 and result_kind::text = $3`,
        [jobId, spaceId, kind],
      );
      const totalRow = totalRows.at(0);
      const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
      const page = effectivePage(requestedPage, totalItems, pageSize);
      const items = await this.dataSource.query<ScrapeResultRow[]>(
        `select id, canonical_url, final_url, media_type, title, state::text as state,
                result_kind::text as result_kind, failure_code, created_at
           from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2 and result_kind::text = $3
          order by created_at desc, id desc
          limit $4 offset $5`,
        [jobId, spaceId, kind, pageSize, numberedPageOffset(page, pageSize)],
      );
      return numberedPage({ items, page, pageSize, totalItems });
    };

    const [resultsPage, discoveriesPage] = await Promise.all([
      loadPage("content", pages.resultsPage ?? 1),
      loadPage("discovery", pages.discoveriesPage ?? 1),
    ]);

    const attemptTotalRows = await this.dataSource.query<Array<{ count: string }>>(
      `select count(*)::text as count
         from public.web_scrape_runs
        where job_id = $1 and knowledge_space_id = $2`,
      [jobId, spaceId],
    );
    const attemptTotalRow = attemptTotalRows.at(0);
    const attemptTotal = Number.parseInt(attemptTotalRow?.count ?? "0", 10);
    const attemptsPageNumber = effectivePage(pages.attemptsPage ?? 1, attemptTotal, pageSize);
    const attempts = await this.dataSource.query<ScrapeAttemptRow[]>(
      `select id, attempt, state::text as state, counts, failure_code,
              failure_summary, started_at, completed_at
         from public.web_scrape_runs
        where job_id = $1 and knowledge_space_id = $2
        order by attempt asc, id asc
        limit $3 offset $4`,
      [jobId, spaceId, pageSize, numberedPageOffset(attemptsPageNumber, pageSize)],
    );

    return {
      job,
      results: resultsPage.items,
      resultsPage,
      discoveries: discoveriesPage.items,
      discoveriesPage,
      attempts,
      attemptsPage: numberedPage({
        items: attempts,
        page: attemptsPageNumber,
        pageSize,
        totalItems: attemptTotal,
      }),
    };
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
      return await this.get(scope, rows[0].create_web_scrape_job);
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async cancel(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation("public.request_web_scrape_cancel", scope, jobId, key);
  }

  async retry(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation("public.request_web_scrape_retry", scope, jobId, key);
  }

  async fail(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation("public.fail_web_scrape_job", scope, jobId, key);
  }

  async remove(scope: ScrapeScope, jobId: string, key: string) {
    return this.simpleMutation("public.delete_web_scrape_job", scope, jobId, key);
  }

  private async simpleMutation(fn: string, scope: ScrapeScope, jobId: string, key: string) {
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
    const payload = typeof body === "object" && body !== null ? body : {};
    const decisions = (payload as { decisions?: Array<{ resultId: string; decision: string }> })
      .decisions;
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
    const payload = typeof body === "object" && body !== null ? body : {};
    const resultIds = (payload as { resultIds?: string[] }).resultIds;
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
      const created = await this.dataSource.query<Array<Record<string, unknown>>>(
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
