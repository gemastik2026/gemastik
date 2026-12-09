import "server-only";
import type { KnowledgeAuthorizationContext } from "@/lib/knowledge/context";
import type { LightRagClient } from "@/lib/lightrag/client";

export type RetentionPorts = {
  claimExpired(
    now: string,
    limit: number,
  ): Promise<
    Array<{
      id: string;
      spaceId: string;
      itemId: string;
      candidateWorkspaceKey: string;
      candidateDocumentKey: string;
      originalStorageKey: string;
      normalizedStorageKey: string;
      derivativeStorageKey: string | null;
      pipelineHash: string;
      state: string;
      resultState: string;
    }>
  >;

  deleteCandidate(input: {
    input: {
      client: LightRagClient;
      workspaceKey: string;
      documentKey: string;
      revisionId: string;
      checksum: string;
      pipelineHash: string;
      signal: AbortSignal;
    };
  }): Promise<void>;

  deleteStorageObject(storageKey: string): Promise<void>;

  markExpired(input: { revisionId: string }): Promise<void>;
};

export type RescrapePorts = {
  createRescrapeRun(input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
  }): Promise<string>;
};

export async function rescrapeUrlSource(
  input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
  },
  ports: RescrapePorts,
): Promise<{ runId: string }> {
  const runId = await ports.createRescrapeRun({
    context: input.context,
    sourceId: input.sourceId,
  });
  return { runId };
}

export async function expireCandidates(
  now: string,
  limit: number,
  ports: RetentionPorts,
): Promise<number> {
  const expired = await ports.claimExpired(now, limit);
  if (expired.length === 0) return 0;

  let expiredCount = 0;
  for (const item of expired) {
    // An indexed result has no candidate-expiry deadline: its normalized bytes
    // and its isolated LightRAG document are the preserved non-serving index
    // needed for a later Publish after Unpublish.
    if (item.resultState === "indexed" || item.state === "kept") {
      continue;
    }
    if (item.normalizedStorageKey) {
      await ports.deleteStorageObject(item.normalizedStorageKey);
    }
    if (item.derivativeStorageKey) {
      await ports.deleteStorageObject(item.derivativeStorageKey);
    }

    await ports.deleteCandidate({
      input: {
        client: undefined as unknown as LightRagClient,
        workspaceKey: item.candidateWorkspaceKey,
        documentKey: item.candidateDocumentKey,
        revisionId: item.id,
        checksum: item.pipelineHash,
        pipelineHash: item.pipelineHash,
        signal: new AbortController().signal,
      },
    });

    await ports.markExpired({ revisionId: item.id });
    expiredCount++;
  }

  return expiredCount;
}
