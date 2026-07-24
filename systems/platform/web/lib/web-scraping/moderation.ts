import "server-only";
import { createHash } from "node:crypto";
import type { CandidateArtifact } from "./types";
import type { AdapterMediaType } from "@/lib/lightrag/client";

export type ModerationPorts = {
  prepare(input: {
    actorId: string;
    institutionId: string;
    candidateRevisionId: string;
    workerId: string;
  }): Promise<{ sourceId: string; revisionId: string; jobId: string }>;

  getObject(storageKey: string): Promise<{ body: Uint8Array; contentType: string }>;

  getDerivative(storageKey: string): Promise<{ body: Uint8Array; contentType: string }>;

  indexRevision(input: {
    workspaceSecret: string;
    institutionId: string;
    sourceId: string;
    revisionId: string;
    jobId: string;
    workerId: string;
    mediaType: string;
    bytes: Uint8Array;
    agentIds: string[];
    signal: AbortSignal;
    beforeActivate?: () => Promise<void>;
  }): Promise<Array<{ id: string; workspaceKey: string; documentKey: string; contentChecksum: string; pipelineHash: string }>>;

  completeKeep(input: {
    candidateRevisionId: string;
    actorId: string;
    targetPromotedRevisionId: string;
  }): Promise<void>;
};

export async function promoteCandidate(
  input: {
    actorId: string;
    institutionId: string;
    candidateRevisionId: string;
    workerId: string;
    configTargetAgentId: string;
    workspaceSecret: string;
    artifact: CandidateArtifact;
    bytes: Uint8Array;
    mediaType: string;
    agentIds: string[];
  },
  ports: ModerationPorts,
  signal: AbortSignal,
): Promise<{ sourceId: string; revisionId: string }> {
  const prepared = await ports.prepare({
    actorId: input.actorId,
    institutionId: input.institutionId,
    candidateRevisionId: input.candidateRevisionId,
    workerId: input.workerId,
  });

  const stored = await ports.getObject(input.artifact.originalStorageKey);
  const storedChecksum = createHash("sha256").update(stored.body).digest("hex");
  if (storedChecksum !== input.artifact.rawChecksum) {
    throw Object.assign(new Error("CHECKSUM_MISMATCH"), { code: "CHECKSUM_MISMATCH" });
  }

  let promoteBytes = stored.body;
  let promoteMediaType = stored.contentType;

  if (promoteMediaType.startsWith("application/vnd.openxmlformats-officedocument")) {
    try {
      const derivative = await ports.getDerivative(
        `derivatives/${input.artifact.originalStorageKey}`,
      );
      promoteBytes = derivative.body;
      promoteMediaType = derivative.contentType;
    } catch {
      // no PDF derivative available, use original bytes
    }
  }

  await ports.indexRevision({
    workspaceSecret: input.workspaceSecret,
    institutionId: input.institutionId,
    sourceId: prepared.sourceId,
    revisionId: prepared.revisionId,
    jobId: prepared.jobId,
    workerId: input.workerId,
    mediaType: promoteMediaType,
    bytes: promoteBytes,
    agentIds: input.agentIds,
    signal,
    beforeActivate: async () => {
      // Reference probe - if this throws, activation is skipped
      // preserving the previous serving revision
    },
  });

  await ports.completeKeep({
    candidateRevisionId: input.candidateRevisionId,
    actorId: input.actorId,
    targetPromotedRevisionId: prepared.revisionId,
  });

  return { sourceId: prepared.sourceId, revisionId: prepared.revisionId };
}
