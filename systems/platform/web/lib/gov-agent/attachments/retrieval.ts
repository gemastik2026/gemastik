import "server-only";

import type { Citation } from "@/lib/gov-agent/contracts";
import { deriveSessionWorkspaceKey, deriveSessionDocumentKey } from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { Reference } from "@/lib/lightrag/contracts";

export type AttachmentRef = {
  id: string;
  state: string;
  displayName: string;
};

export type ResolvedReference =
  | { kind: "selected"; attachmentId: string }
  | { kind: "ambiguous"; attachmentIds: string[] }
  | { kind: "none" };

export type AnswerFromAttachmentsInput = {
  query: string;
  allowedAttachments: AttachmentRef[];
  secret: string;
  conversationId: string;
  client: LightRagClient;
  signal?: AbortSignal;
  onCitation: (citation: Citation) => void;
  onToken: (delta: string) => void;
};

export function resolveAttachmentReference(input: {
  text: string;
  allowedAttachments: AttachmentRef[];
}): ResolvedReference {
  const { text, allowedAttachments } = input;
  const uuidPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
  const match = text.match(uuidPattern);

  if (match) {
    const id = match[0].toLowerCase();
    const found = allowedAttachments.find((a) => a.id === id && a.state === "ready");
    if (found) return { kind: "selected", attachmentId: id };
    return { kind: "none" };
  }

  const ready = allowedAttachments.filter((a) => a.state === "ready");
  if (ready.length === 0) return { kind: "none" };
  if (ready.length === 1) return { kind: "selected", attachmentId: ready[0].id };
  return { kind: "ambiguous", attachmentIds: ready.map((a) => a.id) };
}

export async function answerFromAttachments(
  input: AnswerFromAttachmentsInput,
): Promise<{ text: string }> {
  const { query, allowedAttachments, secret, conversationId, client, signal, onCitation, onToken } =
    input;
  const workspaceKey = deriveSessionWorkspaceKey({ secret, conversationId });

  const allowlist = new Set(
    allowedAttachments.map((a) =>
      deriveSessionDocumentKey({ secret, conversationId, attachmentId: a.id }),
    ),
  );

  const byDocKey = new Map(
    allowedAttachments.map((a) => [
      deriveSessionDocumentKey({ secret, conversationId, attachmentId: a.id }),
      a,
    ]),
  );

  let references: Reference[] | null = null;
  let text = "";

  for await (const event of client.queryStream(workspaceKey, query, signal)) {
    if (event.type === "references") {
      references = event.references;

      for (const ref of references) {
        if (!allowlist.has(ref.documentKey)) {
          throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
            code: "ATTACHMENT_SCOPE_VIOLATION",
          });
        }
      }

      const seen = new Set<string>();
      for (const ref of references) {
        const attachment = byDocKey.get(ref.documentKey);
        if (attachment && !seen.has(attachment.id)) {
          seen.add(attachment.id);
          const sanitized = attachment.displayName.replace(/[<>]/g, "");
          onCitation({
            sourceId: attachment.id,
            title: `Dokumen Anda: ${sanitized}`,
            location: {},
          });
        }
      }
    } else if (event.type === "token") {
      if (references === null) throw new Error("INVALID_STREAM_ORDER");
      text += event.delta;
      onToken(event.delta);
    } else if (event.type === "error") {
      throw Object.assign(new Error(event.code), {
        code: event.code,
        retryable: event.retryable,
      });
    } else if (event.finishReason === "no_evidence") {
      throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
    }
  }

  if (!references || !text) {
    throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
  }

  return { text };
}
