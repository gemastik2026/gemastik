import "server-only";
import { Document, IngestionPipeline, SentenceSplitter } from "llamaindex";
import { createHash, randomUUID } from "node:crypto";
import { createLlamaIndexModels } from "./model";
import { createVectorStore } from "./vector-store";
import { createAdminSupabase } from "@/lib/supabase/admin";

const PIPELINE_HASH_INPUT = JSON.stringify({
  pipeline: "llamaindex-ingestion-v1",
  splitter: { chunkSize: 512, chunkOverlap: 64 },
  embeddingModel: "nomic-embed-text",
  dimensions: 768,
});

export function computePipelineHash(): string {
  return createHash("sha256").update(PIPELINE_HASH_INPUT).digest("hex");
}

export async function ingestKnowledgeRevision(input: {
  revisionId: string;
  institutionId: string;
  agentId: string;
  agentVersionId: string;
  skillId: string | null;
  sourceId: string;
  sourceTitle: string;
  extracted: { text: string; location: Record<string, unknown> };
  batchId?: string;
}): Promise<{ batchId: string; nodeCount: number; pipelineHash: string }> {
  const { embedModel } = createLlamaIndexModels();
  const vectorStore = createVectorStore();
  const batchId = input.batchId ?? randomUUID();
  const pipelineHash = computePipelineHash();

  const supabase = createAdminSupabase();
  const { error: batchError } = await supabase.from("knowledge_ingestion_batches").insert({
    id: batchId,
    institution_id: input.institutionId,
    agent_id: input.agentId,
    agent_version_id: input.agentVersionId,
    skill_id: input.skillId,
    source_id: input.sourceId,
    revision_id: input.revisionId,
    pipeline_hash: pipelineHash,
    status: "building",
    node_count: 0,
    embedding_dimensions: 768,
  });
  if (batchError) throw batchError;

  const document = new Document({
    id_: input.revisionId,
    text: input.extracted.text,
    metadata: {
      institution_id: input.institutionId,
      agent_id: input.agentId,
      agent_version_id: input.agentVersionId,
      skill_scope: input.skillId ?? "agent-wide",
      source_id: input.sourceId,
      revision_id: input.revisionId,
      source_title: input.sourceTitle,
      document_location: JSON.stringify(input.extracted.location),
      publication_status: "published",
      ingestion_batch_id: batchId,
    },
  });

  const pipeline = new IngestionPipeline({
    transformations: [
      new SentenceSplitter({ chunkSize: 512, chunkOverlap: 64 }),
      embedModel,
    ],
    vectorStore,
    disableCache: true,
  });

  const nodes = await pipeline.run({ documents: [document] });

  if (nodes.length === 0) throw new Error("EMPTY_INGESTION");
  for (const node of nodes) {
    const embedding = node.getEmbedding();
    if (embedding && embedding.length !== 768) {
      throw new Error("EMBEDDING_DIMENSION");
    }
  }

  const { error: updateError } = await supabase
    .from("knowledge_ingestion_batches")
    .update({ node_count: nodes.length, status: "validated" })
    .eq("id", batchId);
  if (updateError) throw updateError;

  return { batchId, nodeCount: nodes.length, pipelineHash };
}
