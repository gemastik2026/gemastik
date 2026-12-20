import { knowledgeOwnerPrefix, type KnowledgeSpace } from "./context";
import { sourceIdSchema } from "./schema";

export {
  resourceCacheTags,
  resourceRevalidationPaths,
  resourcePortalBasePath,
  resourceDetailPath,
  runtimeEligibilityCacheTags,
} from "@/lib/resources/cache";
export type { ResourcePortalDomain } from "@/lib/resources/cache";

function cacheId(value: string): string {
  const parsed = sourceIdSchema.safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error("KNOWLEDGE_CACHE_ID_INVALID"), {
      code: "KNOWLEDGE_CACHE_ID_INVALID",
    });
  }
  return parsed.data;
}

export function knowledgeOwnerCacheTag(space: KnowledgeSpace): string {
  return space.ownerScope === "platform"
    ? "knowledge:platform"
    : `knowledge:institution:${knowledgeOwnerPrefix(space)}`;
}

export function knowledgeSourceCacheTag(space: KnowledgeSpace, sourceId: string): string {
  return `${knowledgeOwnerCacheTag(space)}:source:${cacheId(sourceId)}`;
}

export function knowledgeBatchCacheTag(space: KnowledgeSpace, batchId: string): string {
  return `${knowledgeOwnerCacheTag(space)}:batch:${cacheId(batchId)}`;
}

export function getKnowledgeCacheTags(input: {
  space: KnowledgeSpace;
  sourceId?: string | undefined;
  batchId?: string | undefined;
}): string[] {
  const tags = [knowledgeOwnerCacheTag(input.space)];
  if (input.sourceId) tags.push(knowledgeSourceCacheTag(input.space, input.sourceId));
  if (input.batchId) tags.push(knowledgeBatchCacheTag(input.space, input.batchId));
  return tags;
}
