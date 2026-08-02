import "server-only";
import { createHash } from "node:crypto";
import type { CandidateArtifact } from "./types";
import type { AdapterMediaType } from "@/lib/lightrag/client";
import type { MappingSummary } from "@/lib/lightrag/lifecycle";
import { KNOWLEDGE_SNAPSHOT_BUCKET, knowledgeRevisionSnapshotPath } from "@/lib/knowledge/snapshots";
import { knowledgeEditSchema } from "@/lib/knowledge/schema";

export type ModerationPorts = {
  resolveSource(input: {
    actorId: string;
    institutionId: string;
    candidateRevisionId: string;
  }): Promise<{ sourceId: string }>;

  getObject(storageKey: string): Promise<{ body: Uint8Array; contentType: string }>;

  putSnapshot(input: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: "text/markdown";
    upsert: false;
  }): Promise<void>;

  removeSnapshot(input: { bucket: string; path: string }): Promise<void>;

  prepare(input: {
    actorId: string;
    institutionId: string;
    candidateRevisionId: string;
    workerId: string;
    revisionId: string;
    title: string;
    bucket: string;
    path: string;
    contentChecksum: string;
    leaseSeconds?: number;
  }): Promise<{ sourceId: string; revisionId: string; jobId: string }>;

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
  }): Promise<{ activated: boolean; mappings: MappingSummary[] }>;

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
    title?: string;
  },
  ports: ModerationPorts,
  signal: AbortSignal,
): Promise<{ sourceId: string; revisionId: string }> {
  if (!input.artifact.normalizedStorageKey) {
    throw Object.assign(new Error("NO_NORMALIZED_OBJECT"), { code: "NO_NORMALIZED_OBJECT" });
  }

  const stored = await ports.getObject(input.artifact.normalizedStorageKey);
  const storedChecksum = createHash("sha256").update(stored.body).digest("hex");
  if (storedChecksum !== input.artifact.normalizedChecksum) {
    throw Object.assign(new Error("CHECKSUM_MISMATCH"), { code: "CHECKSUM_MISMATCH" });
  }

  const { sourceId } = await ports.resolveSource({
    actorId: input.actorId,
    institutionId: input.institutionId,
    candidateRevisionId: input.candidateRevisionId,
  });

  const markdownText = new TextDecoder("utf-8", { fatal: true }).decode(stored.body);
  const title = knowledgeEditSchema.parse({
    title: input.title ?? "Dokumen web",
    markdown: markdownText,
  }).title;
  const bytes = new TextEncoder().encode(markdownText);
  const revisionId = crypto.randomUUID();
  const path = knowledgeRevisionSnapshotPath({
    institutionId: input.institutionId,
    sourceId,
    revisionId,
    checksum: storedChecksum,
  });

  await ports.putSnapshot({
    bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
    path,
    bytes,
    contentType: "text/markdown",
    upsert: false,
  });

  let prepared: { sourceId: string; revisionId: string; jobId: string };
  try {
    prepared = await ports.prepare({
      actorId: input.actorId,
      institutionId: input.institutionId,
      candidateRevisionId: input.candidateRevisionId,
      workerId: input.workerId,
      revisionId,
      title,
      bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      path,
      contentChecksum: storedChecksum,
      leaseSeconds: 90,
    });
  } catch (error) {
    // The SQL preparation is a single transaction: any failure means no
    // revision references the snapshot yet, so the uploaded object is an
    // orphan and is compensated. Once a revision exists, its snapshot is
    // retained even if activation later fails or is superseded.
    await ports.removeSnapshot({
      bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      path,
    }).catch(() => undefined);
    throw error;
  }

  const result = await ports.indexRevision({
    workspaceSecret: input.workspaceSecret,
    institutionId: input.institutionId,
    sourceId: prepared.sourceId,
    revisionId: prepared.revisionId,
    jobId: prepared.jobId,
    workerId: input.workerId,
    mediaType: "text/markdown",
    bytes,
    agentIds: input.agentIds,
    signal,
    beforeActivate: async () => {
      // Reference probe - if this throws, activation is skipped
      // preserving the previous serving revision.
    },
  });

  if (result.activated === true) {
    await ports.completeKeep({
      candidateRevisionId: input.candidateRevisionId,
      actorId: input.actorId,
      targetPromotedRevisionId: prepared.revisionId,
    });
  }

  return { sourceId: prepared.sourceId, revisionId: prepared.revisionId };
}
