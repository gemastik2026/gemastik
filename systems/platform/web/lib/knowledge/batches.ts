import "server-only";
import { apiServerRequest } from "@/lib/api/server-request";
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
  const response = await apiServerRequest<KnowledgeBatchDetail>(
    `${knowledgeApiBasePath(input.context)}/batches/${encodeURIComponent(input.batchId)}`,
  );
  if (response.status === 404) throw new Error("Batch tidak ditemukan.");
  if (!response.ok || !response.data) throw new Error("Batch tidak dapat dimuat.");
  return response.data;
}
