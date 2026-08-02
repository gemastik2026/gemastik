import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  cursorPage,
  escapePostgrestLike,
  parseCursor,
  quotePostgrestValue,
  readSearchParam,
  validateCursor,
  type CursorPage,
  type SearchParamValue,
  type StableCursor,
} from "@/lib/management/query";
import type {
  KnowledgeItemListItem,
  KnowledgePublicationAction,
  KnowledgePublicationState,
  KnowledgeProcessingStatus,
  KnowledgeSourceKind,
  KnowledgeSourceListItem,
} from "./types";
import { GLOBAL_KNOWLEDGE_SPACE_ID } from "./context";

export const KNOWLEDGE_ITEM_PAGE_SIZE = 25;

export const SAFE_KNOWLEDGE_ITEM_COLUMNS = [
  "id", "title", "kind", "indexed_revision_id", "active_revision_id",
  "publication_action", "publication_failure_code", "updated_at",
].join(",");

const itemCursorSchema = {
  value: z.iso.datetime({ offset: true }),
  id: z.uuid(),
};

export type KnowledgeItemsQuery = {
  status: KnowledgePublicationState | null;
  cursor: string | null;
};

export type KnowledgeItemCounts = {
  published: number;
  unpublished: number;
};

/** Compatibility contract for the original source intake collection. */
export type KnowledgeCollectionQuery = {
  search?: string;
  type?: KnowledgeSourceKind;
  status?: KnowledgeProcessingStatus;
  cursor: StableCursor | null;
  limit: 25;
};

export type KnowledgeCollectionPage = CursorPage<KnowledgeSourceListItem> & {
  hasActiveJobs: boolean;
  filtered: boolean;
  statusCounts: Record<KnowledgeProcessingStatus, number>;
};

export type KnowledgeItemQueryChain = {
  select(columns: string): KnowledgeItemQueryChain;
  eq(column: string, value: unknown): KnowledgeItemQueryChain;
  not(column: string, op: string, value: unknown): KnowledgeItemQueryChain;
  is(column: string, value: null): KnowledgeItemQueryChain;
  order(column: string, options: { ascending: boolean }): KnowledgeItemQueryChain;
  limit(count: number): KnowledgeItemQueryChain;
  or(expression: string): KnowledgeItemQueryChain;
  then<T>(
    onfulfilled: (value: { data: Array<Record<string, unknown>> | null; error: { message: string } | null }) => T | PromiseLike<T>,
  ): Promise<T>;
};

export type KnowledgeItemQueryDb = {
  from(table: string): KnowledgeItemQueryChain;
};

export function parseKnowledgeItemsQuery(input: Record<string, SearchParamValue>): KnowledgeItemsQuery {
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "published" || statusValue === "unpublished" ? statusValue : null;
  return { status, cursor: readSearchParam(input.cursor) ?? null };
}

export function parseKnowledgeCollectionQuery(input: Record<string, SearchParamValue>): KnowledgeCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const typeValue = readSearchParam(input.type);
  const type = typeValue === "file" || typeValue === "text" || typeValue === "url" || typeValue === "web"
    ? typeValue
    : undefined;
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "uploaded" || statusValue === "parsing"
    || statusValue === "awaiting_review" || statusValue === "rejected"
    || statusValue === "approved" || statusValue === "indexing"
    || statusValue === "ready" || statusValue === "parse_failed"
    || statusValue === "index_failed" || statusValue === "pending"
    || statusValue === "processing" || statusValue === "failed"
    || statusValue === "superseded"
    ? statusValue
    : undefined;
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.iso.datetime({ offset: true }),
      id: z.uuid(),
    });
  } catch {
    cursor = null;
  }
  return { search, type, status, cursor, limit: 25 };
}

export function getKnowledgeItemsQuery(
  db: KnowledgeItemQueryDb,
  input: { spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID; status: KnowledgePublicationState | null; cursor: StableCursor | null },
): KnowledgeItemQueryChain {
  const backwards = input.cursor?.direction === "previous";
  let query = db
    .from("knowledge_sources")
    .select(SAFE_KNOWLEDGE_ITEM_COLUMNS)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("is_active", true)
    .not("indexed_revision_id", "is", null)
    .order("updated_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(KNOWLEDGE_ITEM_PAGE_SIZE + 1);
  if (input.status === "published") query = query.not("active_revision_id", "is", null);
  if (input.status === "unpublished") query = query.is("active_revision_id", null);
  if (input.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(input.cursor.value);
    query = query.or(`updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`);
  }
  return query;
}

function mapKnowledgeItemRow(row: Record<string, unknown>): KnowledgeItemListItem {
  const activeRevisionId = (row.active_revision_id as string | null) ?? null;
  return {
    id: row.id as string,
    title: row.title as string,
    kind: row.kind as KnowledgeItemListItem["kind"],
    publicationState: activeRevisionId ? "published" : "unpublished",
    pendingAction: (row.publication_action as KnowledgePublicationAction | null) ?? null,
    indexedRevisionId: row.indexed_revision_id as string,
    activeRevisionId,
    updatedAt: row.updated_at as string,
  };
}

export async function getKnowledgeItems(input: {
  spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
  status: KnowledgePublicationState | null;
  cursor: string | null;
}): Promise<CursorPage<KnowledgeItemListItem>> {
  const parsed = parseKnowledgeItemsQuery({ status: input.status ?? undefined, cursor: input.cursor ?? undefined });
  let stable: StableCursor | null = null;
  try { stable = validateCursor(parseCursor(parsed.cursor ?? undefined), itemCursorSchema); } catch { stable = null; }
  const supabase = createAdminSupabase();
  const query = getKnowledgeItemsQuery(supabase as unknown as KnowledgeItemQueryDb, {
    spaceId: input.spaceId,
    status: parsed.status,
    cursor: stable,
  });
  const { data, error } = await query;
  if (error) throw new Error("Item pengetahuan tidak dapat dimuat.");
  const items = ((data ?? []) as Array<Record<string, unknown>>).map(mapKnowledgeItemRow);
  return cursorPage({
    rows: items,
    limit: KNOWLEDGE_ITEM_PAGE_SIZE,
    incoming: stable,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
}

export async function getKnowledgeItemCounts(spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID): Promise<KnowledgeItemCounts> {
  const [{ count: published }, { count: unpublished }] = await Promise.all([
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .not("active_revision_id", "is", null),
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .is("active_revision_id", null),
  ]);
  return { published: published ?? 0, unpublished: unpublished ?? 0 };
}

export async function queryKnowledgeCollection(input: {
  spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
  query: KnowledgeCollectionQuery;
  port: {
    list(input: {
      spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
      search?: string;
      type?: KnowledgeSourceKind;
      status?: KnowledgeProcessingStatus;
      order: { column: string; ascending: boolean }[];
      limit: number;
      cursor: StableCursor | null;
    }): Promise<KnowledgeSourceListItem[]>;
  };
}): Promise<KnowledgeCollectionPage> {
  const backwards = input.query.cursor?.direction === "previous";
  const rows = await input.port.list({
    spaceId: input.spaceId,
    search: input.query.search,
    type: input.query.type,
    status: input.query.status,
    order: [
      { column: "updated_at", ascending: backwards },
      { column: "id", ascending: backwards },
    ],
    limit: input.query.limit + 1,
    cursor: input.query.cursor,
  });
  const page = cursorPage({
    rows,
    limit: input.query.limit,
    incoming: input.query.cursor,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
  return {
    ...page,
    hasActiveJobs: false,
    filtered: Boolean(input.query.search || input.query.type || input.query.status),
    statusCounts: {
      uploaded: 0,
      parsing: 0,
      awaiting_review: 0,
      rejected: 0,
      approved: 0,
      indexing: 0,
      ready: 0,
      parse_failed: 0,
      index_failed: 0,
      pending: 0,
      processing: 0,
      failed: 0,
      superseded: 0,
    },
  };
}

export async function getKnowledgeCollection(
  spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID,
  query: KnowledgeCollectionQuery,
): Promise<KnowledgeCollectionPage> {
  const supabase = createAdminSupabase();
  const result = await queryKnowledgeCollection({
    spaceId,
    query,
    port: {
      async list(input) {
        const backwards = input.cursor?.direction === "previous";
        let request = supabase
          .from("knowledge_sources")
          .select("id,title,kind,status,updated_at")
          .eq("knowledge_space_id", input.spaceId)
          .eq("is_active", true)
          .order(input.order[0].column, { ascending: input.order[0].ascending })
          .order(input.order[1].column, { ascending: input.order[1].ascending })
          .limit(input.limit);
        if (input.search) {
          request = request.ilike("title", quotePostgrestValue(`%${escapePostgrestLike(input.search)}%`));
        }
        if (input.type) request = request.eq("kind", input.type as never);
        if (input.status) request = request.eq("status", input.status as never);
        if (input.cursor) {
          const operator = backwards ? "gt" : "lt";
          const value = quotePostgrestValue(input.cursor.value);
          request = request.or(
            `updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`,
          );
        }
        const { data, error } = await request;
        if (error) throw new Error("Daftar sumber pengetahuan tidak dapat dimuat.");
        return (data ?? []).map((row) => ({
          id: row.id,
          title: row.title,
          kind: row.kind as KnowledgeSourceKind,
          status: row.status as KnowledgeProcessingStatus,
          updatedAt: row.updated_at,
        }));
      },
    },
  });
  const statuses: KnowledgeProcessingStatus[] = [
    "uploaded", "parsing", "awaiting_review", "rejected", "approved", "indexing",
    "ready", "parse_failed", "index_failed", "pending", "processing", "failed", "superseded",
  ];
  const counts = await Promise.all(statuses.map(async (status) => {
    const { count } = await supabase
      .from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .eq("status", status as never);
    return [status, count ?? 0] as const;
  }));
  const statusCounts = Object.fromEntries(counts) as Record<KnowledgeProcessingStatus, number>;
  return {
    ...result,
    hasActiveJobs: statusCounts.uploaded + statusCounts.parsing + statusCounts.indexing
      + statusCounts.pending + statusCounts.processing > 0,
    statusCounts,
  };
}
