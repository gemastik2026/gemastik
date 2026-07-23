import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { cursorPage, escapePostgrestLike, parseCursor, quotePostgrestValue, readSearchParam, validateCursor, type CursorPage, type SearchParamValue } from "@/lib/management/query";

export type AgentCollectionItem = {
  id: string;
  name: string;
  description: string;
  status: "draft" | "published";
  activeVersionNumber: number | null;
  updatedAt: string;
};

export type AgentCollectionQuery = {
  search?: string;
  status?: "draft" | "published";
  cursor: ReturnType<typeof parseCursor>;
  limit: 25;
};

export function parseAgentCollectionQuery(input: Record<string, SearchParamValue>): AgentCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "draft" || statusValue === "published" ? statusValue : undefined;
  let cursor: ReturnType<typeof parseCursor> = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.iso.datetime({ offset: true }),
      id: z.uuid(),
    });
  } catch { cursor = null; }
  return { search, status, cursor, limit: 25 };
}

export async function getAgentCollection(
  institutionId: string,
  query: AgentCollectionQuery,
): Promise<CursorPage<AgentCollectionItem>> {
  const supabase = createAdminSupabase();
  const backwards = query.cursor?.direction === "previous";
  let request = supabase.from("agents")
    .select("id,name,description,status,active_version_id,updated_at")
    .eq("institution_id", z.uuid().parse(institutionId))
    .order("updated_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(query.limit + 1);
  if (query.search) {
    const pattern = quotePostgrestValue(`%${escapePostgrestLike(query.search)}%`);
    request = request.or(`name.ilike.${pattern},description.ilike.${pattern}`);
  }
  if (query.status) request = request.eq("status", query.status);
  if (query.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(query.cursor.value);
    request = request.or(`updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${query.cursor.id})`);
  }
  const { data, error } = await request;
  if (error) throw new Error("Daftar agent tidak dapat dimuat.");
  const activeVersionIds = data.flatMap((agent) => agent.active_version_id ? [agent.active_version_id] : []);
  const versionsResult = activeVersionIds.length
    ? await supabase.from("agent_versions").select("id,agent_id,version_number").eq("institution_id", institutionId).in("id", activeVersionIds)
    : { data: [], error: null };
  if (versionsResult.error) throw new Error("Ringkasan versi agent tidak dapat dimuat.");
  const versions = new Map((versionsResult.data ?? []).map((version) => [version.id, version]));
  return cursorPage({
    rows: data.map((agent) => {
      const active = agent.active_version_id ? versions.get(agent.active_version_id) : undefined;
      return {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        status: agent.status,
        activeVersionNumber: active?.agent_id === agent.id ? active.version_number : null,
        updatedAt: agent.updated_at,
      };
    }),
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (agent) => ({ value: agent.updatedAt, id: agent.id }),
  });
}
