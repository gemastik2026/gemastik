import { sourceIdSchema } from "./schema";

export const KNOWLEDGE_GLOBAL_CACHE_TAG = "knowledge:global";

function cacheId(value: string): string {
  const parsed = sourceIdSchema.safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error("KNOWLEDGE_CACHE_ID_INVALID"), {
      code: "KNOWLEDGE_CACHE_ID_INVALID",
    });
  }
  return parsed.data;
}

export function knowledgeGlobalSourceCacheTag(sourceId: string): string {
  return `knowledge:global:source:${cacheId(sourceId)}`;
}

export function knowledgeGlobalBatchCacheTag(batchId: string): string {
  return `knowledge:global:batch:${cacheId(batchId)}`;
}

export function getKnowledgeCacheTags(input: {
  sourceId?: string;
  batchId?: string;
} = {}): string[] {
  const tags = [KNOWLEDGE_GLOBAL_CACHE_TAG];
  if (input.sourceId) tags.push(knowledgeGlobalSourceCacheTag(input.sourceId));
  if (input.batchId) tags.push(knowledgeGlobalBatchCacheTag(input.batchId));
  return tags;
}
