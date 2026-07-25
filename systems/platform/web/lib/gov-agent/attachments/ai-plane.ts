import "server-only";

import { deriveSessionWorkspaceKey as deriveWorkspace, deriveSessionDocumentKey as deriveDoc } from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { AdapterMediaType } from "@/lib/lightrag/contracts";

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes) as BufferSource);
  return hexFromBuffer(hash);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { deriveSessionWorkspaceKey, deriveSessionDocumentKey } from "@/lib/lightrag/keys";

export type ProcessAttachmentInput = {
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  conversationId: string;
  attachmentId: string;
  secret: string;
  client: LightRagClient;
  signal?: AbortSignal;
};

export type ProcessAttachmentResult = {
  status: "processing" | "ready" | "failed";
};

export async function processAttachment(
  input: ProcessAttachmentInput,
): Promise<ProcessAttachmentResult> {
  const {
    bytes,
    mime,
    filename,
    conversationId,
    attachmentId,
    secret,
    client,
    signal,
  } = input;
  const documentKey = deriveDoc({ secret, conversationId, attachmentId });
  const workspaceKey = deriveWorkspace({ secret, conversationId });
  const readiness = await client.getReadiness(workspaceKey, signal);

  const uploadResult = await client.uploadDocument(
    workspaceKey,
    {
      documentKey,
      filename: filename ?? attachmentId,
      mediaType: mime as AdapterMediaType,
      contentChecksum: await sha256(bytes),
      pipelineHash: readiness.pipelineHash,
    },
    bytes,
    undefined,
    signal,
  );

  if (uploadResult.status === "failed") return { status: "failed" };

  const POLL_INTERVAL = 1000;
  const MAX_POLLS = 100;

  for (let i = 0; i < MAX_POLLS; i++) {
    await sleep(POLL_INTERVAL);
    signal?.throwIfAborted();
    const status = await client.getDocument(workspaceKey, documentKey, signal);
    if (status.status === "processed") return { status: "ready" };
    if (status.status === "failed") return { status: "failed" };
  }

  return { status: "processing" };
}
