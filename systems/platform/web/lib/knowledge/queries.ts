import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { cursorPage, escapePostgrestLike, parseCursor, quotePostgrestValue, readSearchParam, validateCursor, type CursorPage, type SearchParamValue, type StableCursor } from "@/lib/management/query";
import type { KnowledgeSourceKind, KnowledgeSourceListItem, KnowledgeProcessingStatus } from "./types";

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

export function parseKnowledgeCollectionQuery(input: Record<string, SearchParamValue>): KnowledgeCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const typeValue = readSearchParam(input.type);
  const type = typeValue === "file" || typeValue === "text" || typeValue === "url" || typeValue === "web" ? typeValue : undefined;
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "pending" || statusValue === "processing" || statusValue === "ready" || statusValue === "failed" ? statusValue : undefined;
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.iso.datetime({ offset: true }),
      id: z.uuid(),
    });
  } catch { cursor = null; }
  return { search, type, status, cursor, limit: 25 };
}

export async function queryKnowledgeCollection({
  institutionId,
  query,
  port,
}: {
  institutionId: string;
  query: KnowledgeCollectionQuery;
  port: {
    list(input: {
      institutionId: string;
      search?: string;
      type?: KnowledgeSourceKind;
      status?: KnowledgeProcessingStatus;
      order: { column: string; ascending: boolean }[];
      limit: number;
      cursor: StableCursor | null;
    }): Promise<KnowledgeSourceListItem[]>;
  };
}): Promise<KnowledgeCollectionPage> {
  const backwards = query.cursor?.direction === "previous";
  const order = [
    { column: "updated_at", ascending: backwards },
    { column: "id", ascending: backwards },
  ];
  const items = await port.list({
    institutionId,
    search: query.search,
    type: query.type,
    status: query.status,
    order,
    limit: query.limit + 1,
    cursor: query.cursor,
  });
  const page = cursorPage({
    rows: items,
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
  return {
    ...page,
    hasActiveJobs: false,
    filtered: !!query.search || !!query.type || !!query.status,
    statusCounts: { pending: 0, processing: 0, ready: 0, failed: 0 },
  };
}

export async function getKnowledgeCollection(
  institutionId: string,
  query: KnowledgeCollectionQuery,
): Promise<KnowledgeCollectionPage> {
  const supabase = createAdminSupabase();
  const result = await queryKnowledgeCollection({
    institutionId,
    query,
    port: {
      async list(input) {
        const backwards = input.cursor?.direction === "previous";
        let request = supabase.from("knowledge_sources")
          .select("id,title,kind,status,updated_at,knowledge_source_revisions!knowledge_source_revisions_source_id_institution_id_fkey(revision_number)")
          .eq("institution_id", z.uuid().parse(institutionId))
          .eq("is_active", true)
          .order(input.order[0].column, { ascending: input.order[0].ascending })
          .order(input.order[1].column, { ascending: input.order[1].ascending })
          .limit(input.limit);
        if (input.search) {
          const pattern = quotePostgrestValue(`%${escapePostgrestLike(input.search)}%`);
          request = request.ilike("title", pattern);
        }
        if (input.type) request = request.eq("kind", input.type as never);
        if (input.status) request = request.eq("status", input.status);
        if (input.cursor) {
          const operator = backwards ? "gt" : "lt";
          const value = quotePostgrestValue(input.cursor.value);
          request = request.or(`updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`);
        }
        const { data, error } = await request;
        if (error) throw new Error("Daftar sumber pengetahuan tidak dapat dimuat.");
        return (data ?? []).map((row) => {
          const related = row.knowledge_source_revisions;
          const revisions = related ? (Array.isArray(related) ? related : [related]) : [];
          return {
            id: row.id,
            title: row.title,
            kind: row.kind as KnowledgeSourceKind,
            status: row.status as KnowledgeProcessingStatus,
            updatedAt: row.updated_at,
            revisionNumber: Math.max(0, ...revisions.map((r) => r.revision_number)),
          };
        });
      },
    },
  });
  const statuses: KnowledgeProcessingStatus[] = ["pending", "processing", "ready", "failed"];
  const counts = await Promise.all(
    statuses.map(async (s) => {
      const { count } = await supabase.from("knowledge_sources")
        .select("id", { head: true, count: "exact" })
        .eq("institution_id", institutionId)
        .eq("is_active", true)
        .eq("status", s);
      return [s, count ?? 0] as const;
    }),
  );
  const statusCounts = Object.fromEntries(counts) as Record<KnowledgeProcessingStatus, number>;
  return {
    ...result,
    hasActiveJobs: (statusCounts.pending + statusCounts.processing) > 0,
    statusCounts,
  };
}
