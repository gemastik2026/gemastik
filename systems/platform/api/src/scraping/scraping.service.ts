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
import { StorageService } from "../storage/storage.service";
import { arrayOf, isArray, nullableTextOf, recordOf, textOf } from "../common/value";

export type ScrapeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

export type ScrapeCollectionQuery = {
  owner?: string | undefined;
  operation?: string | undefined;
  state?: string | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit?: string | undefined;
  mode?: string | undefined;
  page?: string | undefined;
  pageSize?: string | undefined;
  resultsPage?: string | undefined;
  discoveriesPage?: string | undefined;
  attemptsPage?: string | undefined;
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

function isScrapeJobState(value: string): value is (typeof SCRAPE_JOB_STATES)[number] {
  return SCRAPE_JOB_STATES.some((state) => state === value);
}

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
  options_purged_at?: Date | null | undefined;
  reviewed_at?: Date | null | undefined;
  terminal_at?: Date | null | undefined;
  state_changed_at?: Date | undefined;
  created_at: Date;
  updated_at: Date;
  owner_scope?: string | undefined;
  institution_id?: string | null | undefined;
  institution_slug?: string | null | undefined;
  institution_name?: string | null | undefined;
  institution_status?: string | null | undefined;
  cursor_created_at?: string | undefined;
};

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function stringParameter(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

function nullableByteSize(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string") {
    if (!/^(0|[1-9]\d*)$/.test(value)) return null;
    const parsed = BigInt(value);
    return parsed <= maxSafe ? Number(parsed) : null;
  }
  if (typeof value === "bigint") {
    return value >= 0n && value <= maxSafe ? Number(value) : null;
  }
  return null;
}

function normalizedArtifacts(kind: string, value: unknown): string[] {
  const stored = isArray(value)
    ? arrayOf(value).filter((item): item is string => typeof item === "string")
    : [];
  const artifacts = kind === "content" ? [...stored] : stored;
  if (kind === "content") {
    if (!artifacts.includes("preview")) artifacts.unshift("preview");
    if (!artifacts.includes("json")) artifacts.push("json");
  }
  return artifacts;
}

function knowledgeLinkFor(scope: ScrapeScope, row: Record<string, unknown>) {
  const sourceId = textOf(row["id"]);
  return {
    sourceId,
    title: textOf(row["title"]),
    href: `${
      scope.portal === "platform"
        ? "/platform/knowledge"
        : `/workspace/${String(scope.institutionSlug)}/knowledge`
    }/${sourceId}`,
    publicationState: row["active_revision_id"] ? ("published" as const) : ("unpublished" as const),
  };
}

function encodeJobCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}\x00${id}`).toString("base64url");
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
  operation?: string | undefined;
  sourceUrl?: string | undefined;
  options?: unknown;
};

function checksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export type ScrapeDetailPages = {
  resultsPage?: number | undefined;
  discoveriesPage?: number | undefined;
  attemptsPage?: number | undefined;
  pageSize?: number | undefined;
};

@Injectable()
export class ScrapingService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private async spaceId(scope: ScrapeScope): Promise<string> {
    const rows = scope.institutionId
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

  private async jobSpaceId(scope: ScrapeScope, jobId: string): Promise<string> {
    if (scope.portal === "workspace" || scope.institutionId) {
      return this.spaceId(scope);
    }
    const rows = await this.dataSource.query<Array<{ knowledge_space_id: string }>>(
      `select knowledge_space_id from public.web_scrape_jobs
        where id = $1 and deleted_at is null`,
      [jobId],
    );
    const job = rows.at(0);
    if (!job) throw new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");
    return job.knowledge_space_id;
  }

  async list(
    scope: ScrapeScope,
    query: {
      operation?: string | undefined;
      state?: string | undefined;
      search?: string | undefined;
      limit?: number | undefined;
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
    if (query.state && isScrapeJobState(query.state)) {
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
      return {
        ...numberedPage({
          items,
          page,
          pageSize: window.pageSize,
          totalItems,
        }),
        nextCursor: null,
      };
    }

    const cursor = decodeJobCursor(stringParameter(query.cursor));
    const requestedLimit = Number.parseInt(stringParameter(query.limit) ?? "", 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;

    const cursorSql = cursor
      ? ` and (j.created_at, j.id) < ($${String(filter.params.length + 1)}::timestamptz, $${String(filter.params.length + 2)}::uuid)`
      : "";
    const cursorParams = cursor ? [cursor.createdAt, cursor.id] : [];
    const limitParameter = `$${String(filter.params.length + cursorParams.length + 1)}`;

    const rows = await this.dataSource.query<ScrapeJobRow[]>(
      `select j.id, j.knowledge_space_id, j.operation::text as operation,
              j.source_url, j.state::text as state, j.attempt_count, j.counts,
              j.last_error_code, j.last_error_summary, j.options_purged_at,
              j.reviewed_at, j.terminal_at, j.created_at, j.updated_at,
              to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at,
              ks.owner_scope::text as owner_scope, ks.institution_id,
              inst.slug::text as institution_slug, inst.name as institution_name,
              inst.status::text as institution_status
         from public.web_scrape_jobs j
         join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
         left join public.institutions inst on inst.id = ks.institution_id
        where ${filter.sql}${cursorSql}
        order by j.created_at desc, j.id desc
        limit ${limitParameter}`,
      [...filter.params, ...cursorParams, limit + 1],
    );
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items.at(-1);
    return {
      items,
      nextCursor: hasMore && last ? encodeJobCursor(textOf(last.cursor_created_at), last.id) : null,
    };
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
    const counts: Record<(typeof SCRAPE_JOB_STATES)[number], number> = {
      queued: 0,
      scraping: 0,
      needs_review: 0,
      failed: 0,
      cancelled: 0,
      retrying: 0,
      indexing: 0,
      purging: 0,
      completed: 0,
    };
    for (const row of rows) {
      if (isScrapeJobState(row.state)) counts[row.state] = Number.parseInt(row.count, 10);
    }
    return counts;
  }

  private parseCounts(value: unknown) {
    const source =
      value && typeof value === "object" && !Array.isArray(value) ? recordOf(value) : {};
    const number = (key: string) => (typeof source[key] === "number" ? source[key] : 0);
    return {
      discovered: number("discovered"),
      acquired: number("acquired"),
      failed: number("failed"),
      needsReview: number("needsReview"),
      indexing: number("indexing"),
      indexed: number("indexed"),
      rejected: number("rejected"),
    };
  }

  private allowedActions(state: string): string[] {
    switch (state) {
      case "queued":
      case "scraping":
      case "retrying":
        return ["cancel"];
      case "needs_review":
        return ["review", "fail"];
      case "failed":
      case "cancelled":
        return ["retry", "delete"];
      case "completed":
        return ["open_knowledge_items"];
      default:
        return [];
    }
  }

  async get(scope: ScrapeScope, jobId: string, pages?: ScrapeDetailPages) {
    const spaceId = await this.jobSpaceId(scope, jobId);
    const jobs = await this.dataSource.query<Array<Record<string, unknown>>>(
      `select j.id, j.operation::text as operation, j.source_url, j.state::text as state,
              j.counts, j.attempt_count, j.last_error_code, j.last_error_summary,
              j.options_purged_at, j.reviewed_at, j.terminal_at,
              j.created_at, j.updated_at, j.knowledge_space_id,
              ks.owner_scope::text as owner_scope, ks.institution_id,
              inst.slug::text as institution_slug, inst.name as institution_name,
              inst.status::text as institution_status
         from public.web_scrape_jobs j
         join public.knowledge_spaces ks on ks.id = j.knowledge_space_id
         left join public.institutions inst on inst.id = ks.institution_id
        where j.id = $1 and j.knowledge_space_id = $2 and j.deleted_at is null`,
      [jobId, spaceId],
    );
    const job = jobs.at(0);
    if (!job) throw new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");

    const pageSize = Math.min(Math.max(pages?.pageSize ?? 100, 1), 100);
    const loadPage = async (kind: "content" | "discovery", requestedPage: number) => {
      const totalRows = await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2 and result_kind::text = $3`,
        [jobId, spaceId, kind],
      );
      const totalItems = Number.parseInt(totalRows.at(0)?.count ?? "0", 10);
      const page = effectivePage(requestedPage, totalItems, pageSize);
      const items = await this.dataSource.query<Array<Record<string, unknown>>>(
        `select id, canonical_url, final_url, media_type, byte_size, title, description,
                state::text as state, result_kind::text as result_kind, failure_code,
                failed_phase, retryable, available_artifacts, knowledge_source_id,
                normalized_checksum, created_at, updated_at
           from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2 and result_kind::text = $3
          order by created_at desc, id desc
          limit $4 offset $5`,
        [jobId, spaceId, kind, pageSize, numberedPageOffset(page, pageSize)],
      );
      return {
        ...numberedPage({ items, page, pageSize, totalItems }),
        nextCursor: null,
      };
    };

    const [resultsPage, discoveriesPage] = await Promise.all([
      loadPage("content", pages?.resultsPage ?? 1),
      loadPage("discovery", pages?.discoveriesPage ?? 1),
    ]);

    const attemptTotalRows = await this.dataSource.query<Array<{ count: string }>>(
      `select count(*)::text as count
         from public.web_scrape_runs
        where job_id = $1 and knowledge_space_id = $2`,
      [jobId, spaceId],
    );
    const attemptTotal = Number.parseInt(attemptTotalRows.at(0)?.count ?? "0", 10);
    const attemptsPageNumber = effectivePage(pages?.attemptsPage ?? 1, attemptTotal, pageSize);
    const attempts = await this.dataSource.query<Array<Record<string, unknown>>>(
      `select id, attempt, state::text as state, counts, failure_code,
              failure_summary, started_at, completed_at
         from public.web_scrape_runs
        where job_id = $1 and knowledge_space_id = $2
        order by attempt asc, id asc
        limit $3 offset $4`,
      [jobId, spaceId, pageSize, numberedPageOffset(attemptsPageNumber, pageSize)],
    );

    const knowledgeIds = [
      ...new Set(
        [...resultsPage.items, ...discoveriesPage.items]
          .map((row) => row["knowledge_source_id"])
          .filter((value): value is string => typeof value === "string"),
      ),
    ];
    const knowledgeRows = knowledgeIds.length
      ? await this.dataSource.query<Array<Record<string, unknown>>>(
          `select id, title, serving_state::text as serving_state, active_revision_id
             from public.knowledge_sources
            where knowledge_space_id = $1 and id = any($2::uuid[])`,
          [spaceId, knowledgeIds],
        )
      : [];
    const knowledgeLinks = knowledgeRows.map((row) => knowledgeLinkFor(scope, row));

    const mapResult = (row: Record<string, unknown>) => {
      const kind = textOf(row["result_kind"]);
      const sourceId =
        typeof row["knowledge_source_id"] === "string" ? row["knowledge_source_id"] : null;
      return {
        id: row["id"],
        kind,
        state: row["state"],
        canonicalUrl: row["canonical_url"],
        finalUrl: row["final_url"] ?? null,
        title: row["title"] ?? null,
        description: row["description"] ?? null,
        mediaType: row["media_type"] ?? null,
        byteSize: nullableByteSize(row["byte_size"]),
        normalizedChecksum: nullableTextOf(row["normalized_checksum"]),
        availableArtifacts: normalizedArtifacts(kind, row["available_artifacts"]),
        retryable: Boolean(row["retryable"]),
        failure: row["failure_code"]
          ? {
              code: row["failure_code"],
              summary: nullableTextOf(row["failed_phase"]) ?? "",
            }
          : null,
        knowledgeItem: sourceId
          ? (knowledgeLinks.find((link) => link.sourceId === sourceId) ?? null)
          : null,
        createdAt: row["created_at"],
        updatedAt: row["updated_at"],
      };
    };

    const owner =
      job["owner_scope"] === "platform" && job["institution_id"] === null
        ? {
            ownerScope: "platform",
            institutionId: null,
            institutionSlug: null,
            institutionName: null,
            institutionStatus: null,
          }
        : {
            ownerScope: "institution",
            institutionId: job["institution_id"],
            institutionSlug: job["institution_slug"],
            institutionName: job["institution_name"],
            institutionStatus: job["institution_status"],
          };

    return {
      id: job["id"],
      operation: job["operation"],
      sourceUrl: job["source_url"],
      state: job["state"],
      counts: this.parseCounts(job["counts"]),
      attemptCount: job["attempt_count"],
      allowedActions: this.allowedActions(textOf(job["state"])),
      failure: job["last_error_code"]
        ? { code: job["last_error_code"], summary: job["last_error_summary"] ?? "" }
        : null,
      optionsPurgedAt: job["options_purged_at"] ?? null,
      owner,
      createdAt: job["created_at"],
      updatedAt: job["updated_at"],
      attempts: attempts.map((row) => ({
        id: row["id"],
        attempt: row["attempt"],
        state: row["state"],
        counts: this.parseCounts(row["counts"]),
        failure: row["failure_code"]
          ? { code: row["failure_code"], summary: row["failure_summary"] ?? "" }
          : null,
        startedAt: row["started_at"] ?? null,
        completedAt: row["completed_at"] ?? null,
      })),
      attemptsPage: {
        ...numberedPage({
          items: [],
          page: attemptsPageNumber,
          pageSize,
          totalItems: attemptTotal,
        }),
        nextCursor: null,
      },
      results: {
        ...resultsPage,
        items: resultsPage.items.map(mapResult),
      },
      resultsPage: {
        ...resultsPage,
        items: resultsPage.items.map(mapResult),
      },
      discoveries: {
        ...discoveriesPage,
        items: discoveriesPage.items.map(mapResult),
      },
      discoveriesPage: {
        ...discoveriesPage,
        items: discoveriesPage.items.map(mapResult),
      },
      allDiscoveries: discoveriesPage.items.map(mapResult),
      knowledgeLinks,
      reviewedAt: job["reviewed_at"] ?? null,
      terminalAt: job["terminal_at"] ?? null,
    };
  }

  async artifact(input: {
    scope: ScrapeScope;
    jobId: string;
    resultId: string;
    artifact: string;
  }): Promise<{ contentType: string; body: Uint8Array | string }> {
    const spaceId = await this.jobSpaceId(input.scope, input.jobId);
    const rows = await this.dataSource.query<Array<Record<string, unknown>>>(
      `select id, canonical_url, final_url, media_type, byte_size, title, description,
              state::text as state, result_kind::text as result_kind, failure_code,
              failed_phase, retryable, available_artifacts, knowledge_source_id,
              normalized_checksum, links, images, attributes, metadata, markdown_excerpt,
              created_at, updated_at
         from public.web_scrape_item_revisions
        where id = $1 and job_id = $2 and knowledge_space_id = $3`,
      [input.resultId, input.jobId, spaceId],
    );
    const result = rows.at(0);
    if (!result) throw new AppError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");

    if (input.artifact === "json") {
      const {
        id,
        result_kind,
        state,
        canonical_url,
        final_url,
        title,
        description,
        media_type,
        byte_size,
        normalized_checksum,
        available_artifacts,
        retryable,
        failure_code,
        failed_phase,
        markdown_excerpt,
        links,
        images,
        attributes,
        metadata,
        created_at,
        updated_at,
        knowledge_source_id,
      } = result;
      const kind = textOf(result_kind);
      const sourceId = typeof knowledge_source_id === "string" ? knowledge_source_id : null;
      let knowledgeItem: ReturnType<typeof knowledgeLinkFor> | null = null;
      if (sourceId) {
        const sources = await this.dataSource.query<Array<Record<string, unknown>>>(
          `select id, title, serving_state::text as serving_state, active_revision_id
             from public.knowledge_sources
            where knowledge_space_id = $1 and id = $2`,
          [spaceId, sourceId],
        );
        const source = sources.at(0);
        if (source) knowledgeItem = knowledgeLinkFor(input.scope, source);
      }
      const payload = {
        id,
        kind,
        state,
        canonicalUrl: canonical_url,
        finalUrl: final_url,
        title,
        description,
        mediaType: media_type,
        byteSize: nullableByteSize(byte_size),
        normalizedChecksum: normalized_checksum ?? null,
        availableArtifacts: normalizedArtifacts(kind, available_artifacts),
        retryable,
        failure: failure_code ? { code: failure_code, summary: failed_phase ?? "" } : null,
        knowledgeItem,
        markdownExcerpt: markdown_excerpt,
        links: links ?? [],
        images: images ?? [],
        attributes: attributes ?? [],
        metadata: metadata ?? {},
        createdAt: created_at,
        updatedAt: updated_at,
      };
      return {
        contentType: "application/json",
        body: JSON.stringify(payload),
      };
    }

    const formats =
      input.artifact === "preview"
        ? ["draft", "markdown"]
        : input.artifact === "markdown"
          ? ["markdown"]
          : input.artifact === "html"
            ? ["html"]
            : input.artifact === "raw_html"
              ? ["raw_html"]
              : input.artifact === "screenshot"
                ? ["screenshot"]
                : [];
    if (formats.length === 0) throw new AppError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
    const manifests = await this.dataSource.query<Array<Record<string, unknown>>>(
      `select storage_key, media_type, checksum, byte_size, format
         from public.web_scrape_result_artifacts
        where result_id = $1 and knowledge_space_id = $2 and format = any($3::text[])
        order by array_position($3::text[], format), created_at, id
        limit 1`,
      [input.resultId, spaceId, formats],
    );
    const manifest = manifests.at(0);
    if (!manifest) throw new AppError(404, "WEB_SCRAPE_ARTIFACT_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(
      this.storage.buckets.scrape,
      textOf(manifest["storage_key"]),
    );
    if (createHash("sha256").update(bytes).digest("hex") !== manifest["checksum"]) {
      throw new AppError(500, "WEB_SCRAPE_ARTIFACT_CHECKSUM_MISMATCH");
    }
    return {
      contentType: manifest["format"] === "screenshot" ? "image/png" : "text/plain; charset=utf-8",
      body: manifest["format"] === "screenshot" ? bytes : bytes.toString("utf8"),
    };
  }

  async saveMarkdownDraft(
    scope: ScrapeScope,
    jobId: string,
    resultId: string,
    body: unknown,
  ): Promise<{ checksum: string; markdown: string }> {
    const payload = typeof body === "object" && body !== null ? body : {};
    const record = payload as {
      markdown?: unknown;
      expectedChecksum?: unknown;
      checksum?: unknown;
    };
    const markdown = record.markdown;
    const expectedChecksum = record.expectedChecksum ?? record.checksum;
    if (
      typeof markdown !== "string" ||
      markdown.trim().length === 0 ||
      typeof expectedChecksum !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedChecksum)
    ) {
      throw new AppError(400, "WEB_SCRAPE_MARKDOWN_DRAFT_INVALID");
    }

    const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const bytes = Buffer.from(normalized, "utf8");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const spaceId = await this.jobSpaceId(scope, jobId);
    const ownerPrefix = await this.ownerPrefix(spaceId);
    const storageKey = `${ownerPrefix}/${jobId}/${resultId}/draft-${checksum}.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.scrape,
      key: storageKey,
      body: bytes,
      contentType: "text/markdown",
    });

    try {
      const rows = await this.dataSource.query<Array<{ checksum: string }>>(
        `select public.save_web_scrape_markdown_draft(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid,
           $7::text, $8::text, $9::bigint, $10::text
         ) as checksum`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          jobId,
          resultId,
          storageKey,
          checksum,
          bytes.byteLength,
          expectedChecksum,
        ],
      );
      return { checksum: rows.at(0)?.checksum ?? checksum, markdown: normalized };
    } catch (error) {
      await this.storage
        .deleteObject(this.storage.buckets.scrape, storageKey)
        .catch(() => undefined);
      throw this.mapError(error);
    }
  }

  private async ownerPrefix(spaceId: string): Promise<string> {
    const rows = await this.dataSource.query<
      Array<{ owner_scope: string; institution_id: string | null }>
    >(
      `select owner_scope::text as owner_scope, institution_id
         from public.knowledge_spaces
        where id = $1`,
      [spaceId],
    );
    const space = rows.at(0);
    if (!space) throw new AppError(404, "KNOWLEDGE_SPACE_NOT_FOUND");
    if (space.owner_scope === "platform") return "platform";
    if (!space.institution_id) throw new AppError(500, "KNOWLEDGE_SPACE_OWNER_MISSING");
    return space.institution_id;
  }

  async create(scope: ScrapeScope, body: unknown, key: string) {
    if (!body || typeof body !== "object") {
      throw new AppError(400, "WEB_SCRAPE_PAYLOAD_INVALID");
    }
    const record = body as CreateBody & {
      owner?: { kind?: string | undefined; institutionId?: string | undefined } | undefined;
    };
    let target = scope;
    if (
      scope.portal === "platform" &&
      record.owner?.kind === "institution" &&
      typeof record.owner.institutionId === "string"
    ) {
      const institutions = await this.dataSource.query<Array<{ id: string; slug: string }>>(
        `select id, slug from public.institutions
          where id = $1 and status = 'active'`,
        [record.owner.institutionId],
      );
      const institution = institutions.at(0);
      if (!institution) throw new AppError(403, "WEB_SCRAPE_OWNER_UNAUTHORIZED");
      target = {
        ...scope,
        institutionId: institution.id,
        institutionSlug: institution.slug,
      };
    }
    const { owner: _owner, ...payload } = record;
    const request: CreateBody = payload;
    if (
      !["scrape", "crawl", "map"].includes(request.operation ?? "") ||
      typeof request.sourceUrl !== "string" ||
      !/^https?:\/\//i.test(request.sourceUrl)
    ) {
      throw new AppError(400, "WEB_SCRAPE_PAYLOAD_INVALID");
    }
    try {
      const rows = await this.dataSource.query<Array<{ create_web_scrape_job: string }>>(
        `select public.create_web_scrape_job(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::jsonb, $6::uuid, $7::text
         ) as create_web_scrape_job`,
        [
          target.actorId,
          target.portal,
          target.institutionId,
          target.institutionSlug,
          JSON.stringify(request),
          key,
          checksum(request),
        ],
      );
      return await this.get(target, requiredValue(rows.at(0)).create_web_scrape_job);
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
    const decisions = (
      payload as {
        decisions?:
          | Array<{
              resultId: string;
              decision: string;
              checksum?: string | undefined;
              expectedChecksum?: string | undefined;
            }>
          | undefined;
      }
    ).decisions;
    if (!Array.isArray(decisions) || decisions.length === 0) {
      throw new AppError(400, "WEB_SCRAPE_REVIEW_BATCH_INVALID");
    }
    const mapped = decisions.map((decision) => {
      const checksum = decision.checksum ?? decision.expectedChecksum;
      if (decision.decision === "approve") {
        if (typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum)) {
          throw new AppError(400, "WEB_SCRAPE_REVIEW_VERSION_REQUIRED");
        }
      }
      return {
        result_id: decision.resultId,
        next_state: decision.decision === "approve" ? "indexing" : "rejected",
        expected_checksum: typeof checksum === "string" ? checksum : null,
      };
    });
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
    const resultIds = (payload as { resultIds?: string[] | undefined }).resultIds;
    if (!Array.isArray(resultIds) || resultIds.length === 0) {
      throw new AppError(400, "WEB_SCRAPE_MAP_SELECTION_INVALID");
    }
    const spaceId = await this.jobSpaceId(scope, jobId);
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
      const basePath =
        scope.portal === "platform"
          ? "/platform/knowledge/web-scraping/jobs"
          : `/workspace/${String(scope.institutionSlug)}/knowledge/web-scraping/jobs`;
      return {
        jobs: created.map((row) => ({
          id: row["job_id"],
          sourceUrl: row["source_url"],
          href: `${basePath}/${String(row["job_id"])}`,
        })),
      };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  private mapError(error: unknown): AppError {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("WEB_SCRAPE_REVIEW_VERSION_CONFLICT")) {
      return new AppError(409, "WEB_SCRAPE_REVIEW_VERSION_CONFLICT");
    }
    if (message.includes("WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT")) {
      return new AppError(409, "WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT");
    }
    if (message.includes("WEB_SCRAPE_MARKDOWN_DRAFT_INVALID")) {
      return new AppError(400, "WEB_SCRAPE_MARKDOWN_DRAFT_INVALID");
    }
    if (message.includes("WEB_SCRAPE_RESULT_NOT_FOUND")) {
      return new AppError(404, "WEB_SCRAPE_RESULT_NOT_FOUND");
    }
    if (message.includes("WEB_SCRAPE_REVIEW_STATE_INVALID")) {
      return new AppError(409, "WEB_SCRAPE_STATE_INVALID");
    }
    if (message.includes("RESOURCE_SCOPE_FORBIDDEN")) {
      return new AppError(404, "WEB_SCRAPE_JOB_NOT_FOUND");
    }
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

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
