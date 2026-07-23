import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { EMBEDDING_DIMENSIONS } from "@/lib/ai/types";
import { createLlamaIndexModels } from "./model";

export type RetrievalInput = {
  query: string;
  institutionId: string;
  agentId: string;
  agentVersionId: string;
  skillId: string | null;
  sourceIds: string[];
  revisionIds: string[];
  ingestionBatchIds: string[];
  signal?: AbortSignal;
};

export type RetrievalResult = {
  nodes: Array<{ id: string; content: string; score: number; sourceId: string; sourceTitle: string }>;
  citations: Array<{
    sourceId: string;
    title: string;
    location: Record<string, string | number | boolean | null>;
  }>;
};

type MatchDocumentRow = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
};

export async function retrievePublishedKnowledge(
  input: RetrievalInput,
): Promise<RetrievalResult> {
  if (input.ingestionBatchIds.length === 0) {
    return { nodes: [], citations: [] };
  }

  const { embedModel } = createLlamaIndexModels();
  const supabase = createAdminSupabase();

  let embedding: number[];
  try {
    embedding = await embedModel.getTextEmbedding(input.query);
  } catch (error) {
    if (input.signal?.aborted) {
      throw Object.assign(new Error("RETRIEVAL_TIMEOUT"), { code: "RETRIEVAL_TIMEOUT" });
    }
    throw error;
  }

  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw Object.assign(new Error("Embedding dimension mismatch"), { code: "EMBEDDING_DIMENSION" });
  }

  const allowedSourceIds = new Set(input.sourceIds);
  const allowedRevisionIds = new Set(input.revisionIds);
  const allNodes: Array<{ id: string; content: string; score: number; metadata: Record<string, unknown> }> = [];

  for (const batchId of input.ingestionBatchIds) {
    if (input.signal?.aborted) {
      throw Object.assign(new Error("RETRIEVAL_TIMEOUT"), { code: "RETRIEVAL_TIMEOUT" });
    }

    const filter = {
      institution_id: input.institutionId,
      agent_version_id: input.agentVersionId,
      ingestion_batch_id: batchId,
      publication_status: "published",
    };

    const { data, error } = await supabase.rpc("match_documents", {
      query_embedding: `[${embedding.join(",")}]`,
      match_count: 6,
      filter,
    });

    if (error) throw error;

    for (const row of (data ?? []) as MatchDocumentRow[]) {
      const meta = row.metadata;

      if (
        meta.institution_id !== input.institutionId ||
        meta.agent_version_id !== input.agentVersionId ||
        meta.publication_status !== "published" ||
        !allowedSourceIds.has(meta.source_id as string) ||
        !allowedRevisionIds.has(meta.revision_id as string)
      ) {
        throw Object.assign(new Error("Scope violation in retrieved node"), { code: "SCOPE_VIOLATION" });
      }

      allNodes.push({
        id: row.id,
        content: row.content,
        score: row.similarity,
        metadata: meta,
      });
    }
  }

  const seen = new Set<string>();
  const unique = allNodes.filter((node) => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    return true;
  });

  unique.sort((a, b) => b.score - a.score);
  const top = unique.slice(0, 6);

  const nodes = top.map((n) => ({ id: n.id, content: n.content, score: n.score, sourceId: n.metadata.source_id as string, sourceTitle: n.metadata.source_title as string }));
  const citations = [...new Map(
    top.map((n) => [
      n.metadata.source_id as string,
      {
        sourceId: n.metadata.source_id as string,
        title: n.metadata.source_title as string,
        location: (n.metadata.document_location ?? {}) as Record<string, string | number | boolean | null>,
      },
    ]),
  ).values()];

  return { nodes, citations };
}
