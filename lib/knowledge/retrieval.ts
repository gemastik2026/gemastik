import "server-only";

import { aiGateway } from "@/lib/ai/gateway";
import { EMBEDDING_DIMENSIONS } from "@/lib/ai/types";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type RetrievedChunk = {
  chunkId: string; sourceId: string; sourceTitle: string;
  content: string; location: Record<string, unknown>; similarity: number;
};

export async function retrieveKnowledge(input: {
  institutionId: string; agentId: string; skillId: string; query: string; sourceIds?: string[];
}): Promise<{ chunks: RetrievedChunk[]; citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }> }> {
  if (input.sourceIds?.length === 0) return { chunks: [], citations: [] };
  const [embedding] = await aiGateway.embed([input.query]);
  if (!embedding || embedding.length !== EMBEDDING_DIMENSIONS) throw Object.assign(new Error("Dimensi embedding tidak sesuai."), { code: "EMBEDDING_DIMENSION" });
  const supabase = createAdminSupabase();
  const { data, error } = input.sourceIds
    ? await supabase.rpc("match_knowledge_chunks_for_sources", {
      target_institution_id: input.institutionId,
      allowed_source_ids: [...new Set(input.sourceIds)],
      query_embedding: `[${embedding.join(",")}]`,
      similarity_threshold: 0.55,
      result_limit: 6,
    })
    : await supabase.rpc("match_knowledge_chunks", {
      target_institution_id: input.institutionId, target_agent_id: input.agentId, target_skill_id: input.skillId,
      query_embedding: `[${embedding.join(",")}]`, similarity_threshold: 0.55, result_limit: 6,
    });
  if (error) throw error;
  const rows = data ?? [];
  const sourceIds = [...new Set(rows.map((row) => row.source_id))];
  if (input.sourceIds && sourceIds.some((sourceId) => !input.sourceIds!.includes(sourceId))) {
    throw Object.assign(new Error("Hasil pencarian berada di luar snapshot agen."), { code: "RETRIEVAL_SCOPE" });
  }
  if (!input.sourceIds && sourceIds.length) {
    const { data: scopes, error: scopeError } = await supabase.from("agent_knowledge_scopes")
      .select("source_id,skill_id").eq("institution_id", input.institutionId).eq("agent_id", input.agentId).in("source_id", sourceIds)
      .or(`skill_id.is.null,skill_id.eq.${input.skillId}`);
    if (scopeError || sourceIds.some((sourceId) => !scopes?.some((scope) => scope.source_id === sourceId && (scope.skill_id === null || scope.skill_id === input.skillId)))) {
      throw Object.assign(new Error("Hasil pencarian berada di luar cakupan agen."), { code: "RETRIEVAL_SCOPE" });
    }
  }
  const chunks = rows.slice(0, 6).filter((row) => row.similarity >= 0.55).map((row) => ({
    chunkId: row.chunk_id, sourceId: row.source_id, sourceTitle: row.source_title, content: row.content,
    location: (row.location && typeof row.location === "object" && !Array.isArray(row.location) ? row.location : {}) as Record<string, unknown>, similarity: row.similarity,
  }));
  const citations = [...new Map(chunks.map((chunk) => [`${chunk.sourceId}:${JSON.stringify(chunk.location)}`, { sourceId: chunk.sourceId, title: chunk.sourceTitle, location: chunk.location }])).values()];
  return { chunks, citations };
}
