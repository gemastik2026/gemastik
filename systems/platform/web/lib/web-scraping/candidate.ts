import "server-only";
import { createHash } from "node:crypto";
import type { LightRagClient } from "@/lib/lightrag/client";
import { deriveScrapeIndexDocumentKey, deriveScrapeIndexWorkspaceKey } from "@/lib/lightrag/keys";
import { mutationIdempotencyKey } from "@/lib/lightrag/lifecycle";

const abortReason = (signal: AbortSignal): Error => {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Scrape candidate aborted");
};

const wait = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(abortReason(signal));
      },
      { once: true },
    );
  });

export async function ingestCandidate(input: {
  workspaceSecret: string;
  spaceId: string;
  jobId: string;
  resultId: string;
  mediaType:
    | "application/pdf"
    | "text/plain"
    | "text/markdown"
    | "text/x-markdown"
    | "text/html"
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    | "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  bytes: Uint8Array;
  client: LightRagClient;
  signal: AbortSignal;
  pollMilliseconds?: number;
}) {
  const workspaceKey = deriveScrapeIndexWorkspaceKey({
    secret: input.workspaceSecret,
    spaceKey: input.spaceId,
    jobId: input.jobId,
  });
  const documentKey = deriveScrapeIndexDocumentKey({
    secret: input.workspaceSecret,
    spaceKey: input.spaceId,
    jobId: input.jobId,
    resultId: input.resultId,
  });
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const readiness = await input.client.getReadiness(workspaceKey, input.signal);
  await input.client.uploadDocument(
    workspaceKey,
    {
      documentKey,
      filename: documentKey,
      mediaType: input.mediaType,
      contentChecksum,
      pipelineHash: readiness.pipelineHash,
    },
    input.bytes,
    mutationIdempotencyKey(
      "insert",
      documentKey,
      documentKey,
      contentChecksum,
      readiness.pipelineHash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(workspaceKey, documentKey, input.signal);
    if (status.status === "processed") {
      return {
        workspaceKey,
        documentKey,
        contentChecksum,
        pipelineHash: readiness.pipelineHash,
        state: "processed" as const,
      };
    }
    if (status.status === "failed") {
      throw Object.assign(new Error(status.failure?.code ?? "PROCESSING_FAILED"), {
        code: status.failure?.code ?? "PROCESSING_FAILED",
        retryable: status.failure?.retryable ?? true,
      });
    }
    await wait(input.pollMilliseconds ?? 1_000, input.signal);
  }
}

export async function deleteCandidate(input: {
  client: LightRagClient;
  workspaceKey: string;
  documentKey: string;
  revisionId: string;
  checksum: string;
  pipelineHash: string;
  signal: AbortSignal;
}) {
  await input.client.deleteDocument(
    input.workspaceKey,
    input.documentKey,
    mutationIdempotencyKey(
      "delete",
      input.revisionId,
      input.documentKey,
      input.checksum,
      input.pipelineHash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(
      input.workspaceKey,
      input.documentKey,
      input.signal,
    );
    if (status.status === "deleted") return;
    if (status.status === "failed") {
      throw Object.assign(new Error("DELETE_FAILED"), {
        code: "DELETE_FAILED",
        retryable: true,
      });
    }
    await wait(1_000, input.signal);
  }
}
