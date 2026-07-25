import "server-only";
import { createHash } from "node:crypto";

export type PromotionInput = {
  sessionId: string;
  candidateId: string;
  agentId: string;
  institutionId: string;
  sourceRevisionId: string;
};

export type PromotionBundle = {
  candidateId: string;
  sourceRevisionId: string;
  rootChecksum: string;
  archiveChecksum: string;
  archiveBase64: string;
  files: Array<{
    path: string;
    mimeType: string;
    byteSize: number;
    checksum: string;
  }>;
};

export async function promoteEvaluationCandidate(
  input: PromotionInput,
  deps: {
    client: { command: (workspaceKey: string, sessionId: string, command: unknown) => Promise<Record<string, unknown>> };
    workspaceKey: string;
    validator: { validatePackageFilesWithBytes: (archive: Buffer) => Promise<{ valid: boolean }> };
    repo: { commit: (params: Record<string, unknown>) => Promise<{ revisionId: string }> };
    lockVersion: number;
    audit: { append: (entry: Record<string, unknown>) => Promise<void> };
    evaluatorDelete: (sessionId: string) => Promise<void>;
  },
): Promise<{ revisionId: string }> {
  const bundleResponse = await deps.client.command(deps.workspaceKey, input.sessionId, {
    intent: "prepare_promotion",
    candidateId: input.candidateId,
  });

  if ((bundleResponse as Record<string, unknown>).type !== "promotion_bundle") {
    throw new Error("PROMOTION_BUNDLE_INVALID");
  }

  const bundle = (bundleResponse as Record<string, unknown>).bundle as PromotionBundle;

  if (bundle.candidateId !== input.candidateId) {
    throw new Error("PROMOTION_BUNDLE_INVALID");
  }

  const archive = Buffer.from(bundle.archiveBase64, "base64");
  const archiveChecksum = createHash("sha256").update(archive).digest("hex");
  if (archiveChecksum !== bundle.archiveChecksum) {
    throw new Error("PROMOTION_BUNDLE_INVALID");
  }

  const validation = await deps.validator.validatePackageFilesWithBytes(archive);
  if (!validation.valid) {
    throw new Error("PROMOTION_BUNDLE_INVALID");
  }

  const rootChecksum = createHash("sha256").update(archive).digest("hex");
  if (rootChecksum !== bundle.rootChecksum) {
    throw new Error("PROMOTION_BUNDLE_INVALID");
  }

  const result = await deps.repo.commit({
    sourceRevisionId: input.sourceRevisionId,
    archive,
    files: bundle.files,
    source: "ai",
    model: "gemma4:31b",
    lockVersion: deps.lockVersion,
  });

  await deps.audit.append({
    action: "skill_evaluation.promoted",
    objectType: "skill_package_revision",
    objectId: result.revisionId,
    metadata: {
      sessionId: input.sessionId,
      agentId: input.agentId,
      sourceRevisionId: input.sourceRevisionId,
      resultRevisionId: result.revisionId,
    },
  });

  try {
    await deps.evaluatorDelete(input.sessionId);
  } catch {
    // Cleanup failure is non-fatal — promotion already committed
  }

  return { revisionId: result.revisionId };
}
