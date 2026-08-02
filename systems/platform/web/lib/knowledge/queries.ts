import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  cursorPage,
  parseCursor,
  quotePostgrestValue,
  readSearchParam,
  validateCursor,
  type CursorPage,
  type SearchParamValue,
  type StableCursor,
} from "@/lib/management/query";
import type { KnowledgeItemListItem, KnowledgePublicationAction, KnowledgePublicationState } from "./types";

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

export function getKnowledgeItemsQuery(
  db: KnowledgeItemQueryDb,
  input: { institutionId: string; status: KnowledgePublicationState | null; cursor: StableCursor | null },
): KnowledgeItemQueryChain {
  const backwards = input.cursor?.direction === "previous";
  let query = db
    .from("knowledge_sources")
    .select(SAFE_KNOWLEDGE_ITEM_COLUMNS)
    .eq("institution_id", input.institutionId)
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
  institutionId: string;
  status: KnowledgePublicationState | null;
  cursor: string | null;
}): Promise<CursorPage<KnowledgeItemListItem>> {
  const institutionId = z.uuid().parse(input.institutionId);
  const parsed = parseKnowledgeItemsQuery({ status: input.status ?? undefined, cursor: input.cursor ?? undefined });
  let stable: StableCursor | null = null;
  try { stable = validateCursor(parseCursor(parsed.cursor ?? undefined), itemCursorSchema); } catch { stable = null; }
  const supabase = createAdminSupabase();
  const query = getKnowledgeItemsQuery(supabase as unknown as KnowledgeItemQueryDb, {
    institutionId,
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

export async function getKnowledgeItemCounts(institutionId: string): Promise<KnowledgeItemCounts> {
  const [{ count: published }, { count: unpublished }] = await Promise.all([
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("institution_id", institutionId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .not("active_revision_id", "is", null),
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("institution_id", institutionId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .is("active_revision_id", null),
  ]);
  return { published: published ?? 0, unpublished: unpublished ?? 0 };
}
