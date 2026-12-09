import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AppError } from "../common/errors";
import { StorageService } from "../storage/storage.service";

export type KnowledgeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

export type KnowledgeCollectionQuery = {
  owner?: string;
  search?: string;
  type?: string;
  status?: string;
  cursorValue?: string;
  cursorId?: string;
  cursorDirection?: string;
  limit?: string;
};

const KNOWLEDGE_STATUSES = [
  "uploaded", "parsing", "awaiting_review", "rejected", "approved", "indexing",
  "ready", "parse_failed", "index_failed", "pending", "processing", "failed",
  "superseded",
] as const;

const SOURCE_KINDS = ["file", "text", "url", "web"] as const;

const ownerParameter = z.union([z.literal("all"), z.literal("platform"), z.uuid()]);

type OwnerFilter =
  | { kind: "all" }
  | { kind: "platform" }
  | { kind: "institution"; institutionId: string };

type SqlFilter = { sql: string; params: unknown[] };

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function stringParameter(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

@Injectable()
export class KnowledgeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private async spaceId(scope: KnowledgeScope): Promise<string> {
    const rows =
      scope.portal === "workspace"
        ? await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces
              where owner_scope = 'institution' and institution_id = $1`,
            [scope.institutionId],
          )
        : await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces
              where owner_scope = 'platform' limit 1`,
          );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SPACE_NOT_FOUND");
    return rows[0].id;
  }

  private ownerFilter(scope: KnowledgeScope, owner?: string): OwnerFilter {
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
    query: Pick<KnowledgeCollectionQuery, "search" | "type" | "status">,
    options: { includeStatus: boolean },
  ): SqlFilter {
    const clauses = ["src.is_active"];
    const params: unknown[] = [];
    const push = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };

    if (owner.kind === "platform") {
      clauses.push("ks.owner_scope = 'platform'");
    } else if (owner.kind === "institution") {
      clauses.push("ks.owner_scope = 'institution'");
      clauses.push(`ks.institution_id = ${push(owner.institutionId)}::uuid`);
    }

    if (query.search) {
      clauses.push(`src.title ilike ${push(`%${escapeLike(query.search)}%`)}`);
    }
    if (query.type && (SOURCE_KINDS as readonly string[]).includes(query.type)) {
      clauses.push(`src.kind::text = ${push(query.type)}`);
    }
    if (
      options.includeStatus
      && query.status
      && (KNOWLEDGE_STATUSES as readonly string[]).includes(query.status)
    ) {
      clauses.push(`src.status::text = ${push(query.status)}`);
    }

    return { sql: clauses.join(" and "), params };
  }

  private collectionCursor(query: KnowledgeCollectionQuery) {
    const value = stringParameter(query.cursorValue);
    const id = stringParameter(query.cursorId);
    const direction = stringParameter(query.cursorDirection);
    if (direction !== "next" && direction !== "previous") return null;
    if (!value || !z.iso.datetime({ offset: true }).safeParse(value).success) {
      return null;
    }
    if (!id || !z.uuid().safeParse(id).success) return null;
    return { value, id, direction };
  }

  private collectionLimit(query: KnowledgeCollectionQuery) {
    const requested = Number.parseInt(query.limit ?? "", 10);
    if (!Number.isFinite(requested)) return 25;
    return Math.min(Math.max(requested, 1), 200);
  }

  async collection(scope: KnowledgeScope, query: KnowledgeCollectionQuery) {
    const owner = this.ownerFilter(scope, stringParameter(query.owner));
    const normalizedQuery = {
      search: stringParameter(query.search),
      type: stringParameter(query.type),
      status: stringParameter(query.status),
    };
    const filter = this.collectionFilter(owner, normalizedQuery, {
      includeStatus: true,
    });
    const cursor = this.collectionCursor(query);
    const limit = this.collectionLimit(query);

    const cursorSql = cursor
      ? ` and (src.updated_at, src.id) ${cursor.direction === "previous" ? ">" : "<"} ($${filter.params.length + 1}::timestamptz, $${filter.params.length + 2}::uuid)`
      : "";
    const cursorParams = cursor ? [cursor.value, cursor.id] : [];
    const order = cursor?.direction === "previous" ? "asc" : "desc";
    const limitParameter = `$${filter.params.length + cursorParams.length + 1}`;

    const [rows, totalRows] = await Promise.all([
      this.dataSource.query(
        `select src.id, src.title, src.kind::text as kind, src.status::text as status,
                src.updated_at, ks.owner_scope::text as owner_scope,
                ks.institution_id, inst.slug::text as institution_slug,
                inst.name as institution_name, inst.status::text as institution_status
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
           left join public.institutions inst on inst.id = ks.institution_id
          where ${filter.sql}${cursorSql}
          order by src.updated_at ${order}, src.id ${order}
          limit ${limitParameter}`,
        [...filter.params, ...cursorParams, limit],
      ),
      this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
          where ${filter.sql}`,
        filter.params,
      ),
    ]);

    return {
      items: rows as Array<Record<string, unknown>>,
      totalCount: Number.parseInt(totalRows[0]?.count ?? "0", 10),
    };
  }

  async statusCounts(scope: KnowledgeScope, query: KnowledgeCollectionQuery) {
    const owner = this.ownerFilter(scope, stringParameter(query.owner));
    const filter = this.collectionFilter(owner, {}, { includeStatus: false });
    const rows = await this.dataSource.query<Array<{ status: string; count: string }>>(
      `select src.status::text as status, count(*)::text as count
         from public.knowledge_sources src
         join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
        where ${filter.sql}
        group by src.status`,
      filter.params,
    );
    const counts = Object.fromEntries(
      KNOWLEDGE_STATUSES.map((status) => [status, 0]),
    ) as Record<(typeof KNOWLEDGE_STATUSES)[number], number>;
    for (const row of rows) {
      if ((KNOWLEDGE_STATUSES as readonly string[]).includes(row.status)) {
        counts[row.status as (typeof KNOWLEDGE_STATUSES)[number]] =
          Number.parseInt(row.count, 10);
      }
    }
    return counts;
  }

  async intakeQueue(scope: KnowledgeScope, owner?: string) {
    const filter = this.collectionFilter(
      this.ownerFilter(scope, owner),
      {},
      { includeStatus: false },
    );
    return this.dataSource.query(
      `select src.id, src.title, src.kind::text as kind,
              src.status::text as status, src.updated_at
         from public.knowledge_sources src
         join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
        where ${filter.sql}
          and src.indexed_revision_id is null
          and src.kind::text in ('file', 'text', 'url')
        order by src.updated_at desc
        limit 25`,
      filter.params,
    ) as Promise<Array<Record<string, unknown>>>;
  }

  async listSources(scope: KnowledgeScope) {
    const spaceId = await this.spaceId(scope);
    return this.dataSource.query(
      `select id, kind::text as kind, title, source_url, mime_type, byte_size,
              status::text as status, is_active, serving_state::text as serving_state,
              edit_version, created_at, updated_at
         from public.knowledge_sources
        where knowledge_space_id = $1
        order by updated_at desc
        limit 200`,
      [spaceId],
    );
  }

  async original(scope: KnowledgeScope, sourceId: string) {
    const spaceId = await this.spaceId(scope);
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        title: string;
        mime_type: string | null;
        storage_path: string | null;
      }>
    >(
      `select id, title, mime_type, storage_path
         from public.knowledge_sources
        where id = $1 and knowledge_space_id = $2 and is_active`,
      [sourceId, spaceId],
    );
    const source = rows[0];
    if (!source?.storage_path) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(
      this.storage.buckets.knowledge,
      source.storage_path,
    );
    return {
      bytes,
      mimeType: source.mime_type ?? "application/octet-stream",
      filename: `${source.title.replace(/["\\\r\n]/g, "_")}`,
    };
  }

  async publish(input: {
    scope: KnowledgeScope;
    sourceId: string;
    idempotencyKey: string;
  }) {
    return this.changePublication("publish", input);
  }

  async unpublish(input: {
    scope: KnowledgeScope;
    sourceId: string;
    idempotencyKey: string;
  }) {
    return this.changePublication("unpublish", input);
  }

  private async changePublication(
    action: "publish" | "unpublish",
    input: {
      scope: KnowledgeScope;
      sourceId: string;
      idempotencyKey: string;
    },
  ) {
    const { scope } = input;
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_sources
        where id = $1 and knowledge_space_id = (
          select id from public.knowledge_spaces
           where ($2 = 'platform' and owner_scope = 'platform')
              or ($2 = 'workspace' and owner_scope = 'institution' and institution_id = $3)
        )`,
      [input.sourceId, scope.portal, scope.institutionId],
    );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const [source] = await this.dataSource.query<Array<{ edit_version: number }>>(
      `select edit_version from public.knowledge_sources where id = $1`,
      [input.sourceId],
    );
    const fn =
      action === "publish"
        ? "public.request_knowledge_publication"
        : "public.request_knowledge_unpublication";
    try {
      const result = await this.dataSource.query(
        `select ${fn}($1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6, $7::uuid) as result`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          input.sourceId,
          source.edit_version,
          input.idempotencyKey,
        ],
      );
      return result[0]?.result ?? { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("IDEMPOTENCY_CONFLICT")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT");
      }
      if (message.includes("ALREADY_SERVING")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_ALREADY_SERVING");
      }
      if (message.includes("IN_PROGRESS")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IN_PROGRESS");
      }
      if (message.includes("NOT_FOUND")) {
        throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
      }
      throw error;
    }
  }
}
