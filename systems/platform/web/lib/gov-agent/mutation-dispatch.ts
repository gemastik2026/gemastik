import "server-only";

import { callRuntimeMcpToolForServerParsing } from "@/lib/mcp/service";
import { loadAttachmentDocuments } from "./attachments/runtime";
import type { LiveGovAgent } from "./live-agent";

export type MutationDispatchResult = {
  outcome: "submitted" | "handoff";
  message: string;
};

export type DispatchMutationFn = (input: {
  conversationId: string;
  live: LiveGovAgent;
  operation: string;
  arguments: Record<string, unknown>;
  confirmationId: string;
  linkedFormAttachments?: Array<{ attachmentId: string; fieldKey: string }>;
}) => Promise<MutationDispatchResult>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function structuredEnvelope(value: unknown): Record<string, unknown> | null {
  const result = asRecord(value);
  if (!result) return null;
  const structured = asRecord(result.structuredContent);
  if (structured) return structured;
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    const record = asRecord(item);
    if (record?.type !== "text" || typeof record.text !== "string") continue;
    try {
      const parsed = asRecord(JSON.parse(record.text));
      if (parsed) return parsed;
    } catch {
      // ignore
    }
  }
  return null;
}

function safeReference(envelope: Record<string, unknown>): string | null {
  for (const key of ["ticket_number", "reference", "case_reference"]) {
    const value = envelope[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 200) {
      return value;
    }
  }
  return null;
}

export async function dispatchMutation(
  input: {
    conversationId: string;
    live: LiveGovAgent;
    operation: string;
    arguments: Record<string, unknown>;
    confirmationId: string;
    linkedFormAttachments?: Array<{ attachmentId: string; fieldKey: string }>;
  },
  overrides?: {
    loadAttachmentDocuments?: typeof loadAttachmentDocuments;
  },
): Promise<MutationDispatchResult> {
  const { live, operation } = input;
  const tool = live.tools.find(
    (candidate) =>
      candidate.available && candidate.mutation && candidate.runtimeName === operation,
  );
  if (!tool) {
    throw new Error("MCP_UNAVAILABLE");
  }

  const policies =
    tool.documentPolicies.length > 0
      ? tool.documentPolicies
      : live.documentPolicies.filter((policy) => policy.operation === operation);
  const linked = input.linkedFormAttachments ?? [];
  for (const policy of policies) {
    for (const doc of policy.documentFields) {
      if (!doc.required) continue;
      const count = linked.filter((entry) => entry.fieldKey === doc.fieldKey).length;
      if (count < doc.minFiles) {
        throw new Error("DOCUMENT_POLICY_UNMET");
      }
    }
  }

  const loadDocs = overrides?.loadAttachmentDocuments ?? loadAttachmentDocuments;
  const documents = await loadDocs({
    conversationId: input.conversationId,
    attachmentIds: linked.map((entry) => entry.attachmentId),
  });

  try {
    const args: Record<string, unknown> = { ...input.arguments };
    const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    if ("idempotency_key" in properties) args.idempotency_key = input.confirmationId;
    if ("idempotencyKey" in properties) args.idempotencyKey = input.confirmationId;
    if (documents.length > 0) {
      args.documents = documents.map((document) => ({
        fieldKey: linked.find((entry) => entry.attachmentId === document.id)?.fieldKey ?? null,
        displayName: document.displayName,
        detectedMime: document.detectedMime,
        byteSize: document.byteSize,
        checksum: document.checksum,
        contentBase64: Buffer.from(document.bytes).toString("base64"),
      }));
    }

    const result = await callRuntimeMcpToolForServerParsing({
      qualifiedName: tool.runtimeName,
      input: args,
      mutation: true,
      confirmed: true,
      idempotencyKey: input.confirmationId,
    });

    if (result.status === "unknown") {
      return {
        outcome: "handoff",
        message:
          "Status pengajuan tidak dapat dipastikan. Percakapan ditandai untuk pemeriksaan manual oleh petugas.",
      };
    }
    if (result.status !== "success") {
      return {
        outcome: "handoff",
        message:
          "Pengajuan tidak dapat diproses sistem instansi saat ini. Percakapan diteruskan ke petugas.",
      };
    }

    const envelope = structuredEnvelope(result.result);
    if (!envelope || envelope.success !== true) {
      return {
        outcome: "handoff",
        message:
          typeof envelope?.error === "string"
            ? `Pengajuan ditolak sistem instansi: ${envelope.error.slice(0, 200)}. Percakapan diteruskan ke petugas.`
            : "Jawaban sistem instansi tidak dikenali. Percakapan diteruskan ke petugas.",
      };
    }

    const reference = safeReference(envelope);
    return {
      outcome: "submitted",
      message: reference
        ? `Pengajuan berhasil dikirim ke sistem instansi. Nomor referensi: ${reference}.`
        : "Pengajuan berhasil dikirim ke sistem instansi.",
    };
  } finally {
    for (const document of documents) {
      document.bytes.fill(0);
    }
  }
}
