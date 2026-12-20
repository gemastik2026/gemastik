import "server-only";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { knowledgeBatchDetailSchema } from "./api-schemas";
import type { KnowledgeAuthorizationContext } from "./context";
import type { KnowledgeBatchDetail } from "./types";

function knowledgeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/knowledge";
  if (!context.contextInstitutionSlug) throw new Error("Batch tidak ditemukan.");
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
}

export async function getKnowledgeBatchDetail(input: {
  context: KnowledgeAuthorizationContext;
  batchId: string;
}): Promise<KnowledgeBatchDetail> {
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/batches/${encodeURIComponent(input.batchId)}`,
    knowledgeBatchDetailSchema,
  );
  if (response.status === 404) throw new Error("Batch tidak ditemukan.");
  if (!response.ok || !response.data) throw new Error("Batch tidak dapat dimuat.");
  return response.data;
}
