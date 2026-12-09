import "server-only";

import {
  deriveSessionWorkspaceKey as deriveWorkspace,
  deriveSessionDocumentKey as deriveDoc,
} from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return hexFromBuffer(hash);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { deriveSessionWorkspaceKey, deriveSessionDocumentKey } from "@/lib/lightrag/keys";

export type ParseAttachmentInput = {
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  conversationId: string;
  attachmentId: string;
  secret: string;
  client: LightRagClient;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  maxPolls?: number;
};

export type ParsedAttachment = {
  parseJobKey: string;
  parserVersion: string;
  markdown: Uint8Array;
  locationSummary: string;
};

function failure(code: string, retryable = true): Error & { code: string; retryable: boolean } {
  return Object.assign(new Error(code), { code, retryable });
}

function boundedLocationSummary(
  manifest: Awaited<ReturnType<LightRagClient["getParseManifest"]>>,
): string {
  const { statistics } = manifest;
  // Keep this value suitable for the bounded database summary field and derive
  // it exclusively from parser-provided, non-sensitive aggregate statistics.
  return [
    `sections=${String(manifest.sectionCount)}`,
    `textLength=${String(statistics.textLength)}`,
    `headings=${String(statistics.headingCount)}`,
    `tables=${String(statistics.tableCount)}`,
    `formulas=${String(statistics.formulaCount)}`,
    `visualDescriptions=${String(statistics.visualDescriptionCount)}`,
  ].join(",");
}

export async function parseAttachment(input: ParseAttachmentInput): Promise<ParsedAttachment> {
  const {
    bytes,
    mime,
    filename,
    conversationId,
    attachmentId,
    secret,
    client,
    signal,
    pollIntervalMs = 1_000,
    maxPolls = 120,
  } = input;
  const parseJobKey = deriveDoc({ secret, conversationId, attachmentId });
  const workspaceKey = deriveWorkspace({ secret, conversationId });
  const inputChecksum = await sha256(bytes);

  let parseJob = await client.createParseJob(
    workspaceKey,
    {
      parseJobKey,
      filename: filename ?? attachmentId,
      mediaType: mime as never,
      inputChecksum,
      parseProfile: "chat-fast",
    },
    bytes,
    attachmentId,
    signal,
  );

  let polls = 0;
  while (parseJob.status === "queued" || parseJob.status === "parsing") {
    if (polls++ >= maxPolls) throw failure("PROCESSING_TIMEOUT");
    await sleep(pollIntervalMs);
    signal?.throwIfAborted();
    parseJob = await client.getParseJob(workspaceKey, parseJobKey, signal);
  }
  if (parseJob.status === "failed") {
    throw failure(
      parseJob.failure?.code ?? "PROCESSING_FAILED",
      parseJob.failure?.retryable ?? true,
    );
  }
  if (parseJob.status !== "completed") throw failure("PROCESSING_FAILED");

  const manifest = await client.getParseManifest(workspaceKey, parseJobKey, signal);
  if (manifest.inputChecksum !== inputChecksum) {
    throw failure("INPUT_CHECKSUM_MISMATCH", false);
  }
  const markdown = await client.downloadParseMarkdown(workspaceKey, parseJobKey, signal);
  try {
    const markdownChecksum = await sha256(markdown);
    if (markdownChecksum !== manifest.markdownChecksum) {
      throw failure("MARKDOWN_CHECKSUM_MISMATCH", false);
    }
  } catch (error) {
    // parseAttachment owns downloaded Markdown until it returns it. Never
    // leave parser output resident when verification fails.
    markdown.fill(0);
    throw error;
  }

  return {
    parseJobKey,
    parserVersion: manifest.parserVersion,
    markdown,
    locationSummary: boundedLocationSummary(manifest),
  };
}

// Kept as a compatibility shim for callers from before Task 4. New workers
// must use parseAttachment and persist the returned encrypted artifact.
export type ProcessAttachmentInput = ParseAttachmentInput;
export type ProcessAttachmentResult = { status: "processing" | "ready" | "failed" };
export async function processAttachment(
  input: ParseAttachmentInput,
): Promise<ProcessAttachmentResult> {
  const { bytes, mime, filename, conversationId, attachmentId, secret, client, signal } = input;
  const workspaceKey = deriveWorkspace({ secret, conversationId });
  const documentKey = deriveDoc({ secret, conversationId, attachmentId });
  const readiness = await client.getReadiness(workspaceKey, signal);
  const uploaded = await client.uploadDocument(
    workspaceKey,
    {
      documentKey,
      filename: filename ?? attachmentId,
      mediaType: mime as never,
      contentChecksum: await sha256(bytes),
      pipelineHash: readiness.pipelineHash,
    },
    bytes,
    undefined,
    signal,
  );
  if (uploaded.status === "failed") return { status: "failed" };
  for (let i = 0; i < 100; i++) {
    await sleep(1_000);
    signal?.throwIfAborted();
    const status = await client.getDocument(workspaceKey, documentKey, signal);
    if (status.status === "processed") return { status: "ready" };
    if (status.status === "failed") return { status: "failed" };
  }
  return { status: "processing" };
}
