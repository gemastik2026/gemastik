import "server-only";

import { Buffer } from "node:buffer";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import {
  callRuntimeMcpTool,
  callRuntimeMcpToolForServerParsing,
} from "@/lib/mcp/service";
import { readSensitiveValue } from "./vault";
import type { LiveGovAgent } from "./live-agent";
import type { WorkflowSnapshot } from "./contracts";
import { loadAttachmentDocuments } from "./attachments/runtime";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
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
      // Ignore non-JSON text. Runtime MCP tools must return structured data.
    }
  }
  return null;
}

function safeReference(envelope: Record<string, unknown>) {
  const data = asRecord(envelope.data);
  const candidate = data?.ticket_number ?? data?.reference ?? data?.case_reference;
  if (
    typeof candidate === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(candidate)
  ) {
    return candidate;
  }
  return null;
}

export async function executeReadOnlyMcpTool(input: {
  live: LiveGovAgent;
  toolName: string;
  arguments: Record<string, unknown>;
}) {
  const tool = input.live.tools.find(
    (candidate) =>
      candidate.available &&
      !candidate.mutation &&
      (
        candidate.runtimeName === input.toolName
        || candidate.name === input.toolName
      ),
  );
  if (!tool) throw new Error("TOOL_NOT_OFFERED");

  const result = await callRuntimeMcpTool({
    institutionId: tool.institutionId ?? input.live.institutionId,
    toolName: tool.name,
    input: input.arguments,
    mutation: false,
    confirmed: false,
  });
  if (result.status !== "success") {
    throw Object.assign(new Error("MCP_UNAVAILABLE"), {
      code: result.status === "unknown" ? "MUTATION_UNKNOWN" : "MCP_UNAVAILABLE",
      retryable: result.retryable,
    });
  }
  return sanitizeTrace(result.result);
}

export async function confirmAndDispatchMcp(input: {
  conversationId: string;
  live: LiveGovAgent;
  snapshot: WorkflowSnapshot;
  operation: string;
  reviewVersion: number;
}): Promise<{
  outcome: "submitted" | "handoff";
  message: string;
  mutationActionId: string | null;
}> {
  const tool = input.live.tools.find(
    (candidate) =>
      candidate.available &&
      candidate.mutation &&
      (
        candidate.runtimeName === input.operation
        || candidate.name === input.operation
      ),
  );
  if (!tool) {
    return {
      outcome: "handoff",
      message: "Layanan pengajuan sedang tidak tersedia. Silakan coba lagi nanti.",
      mutationActionId: null,
    };
  }

  const argumentsForTool: Record<string, unknown> = {};
  for (const [fieldKey, reference] of Object.entries(input.snapshot.sensitiveRefs)) {
    argumentsForTool[fieldKey] = await readSensitiveValue({
      id: reference,
      conversationId: input.conversationId,
      purpose: "field_collection",
      fieldKey,
    });
  }

  const idempotencyKey =
    input.snapshot.mutationActionId ??
    input.snapshot.confirmationId ??
    crypto.randomUUID();
  const schemaProperties =
    tool.inputSchema.properties &&
    typeof tool.inputSchema.properties === "object" &&
    !Array.isArray(tool.inputSchema.properties)
      ? tool.inputSchema.properties as Record<string, unknown>
      : {};
  if ("idempotency_key" in schemaProperties) {
    argumentsForTool.idempotency_key = idempotencyKey;
  } else if ("idempotencyKey" in schemaProperties) {
    argumentsForTool.idempotencyKey = idempotencyKey;
  }

  const policy = tool.documentPolicies.find(
    (candidate) =>
      candidate.operation === input.operation
      || candidate.operation === tool.name,
  ) ?? null;
  const formAttachments = (input.snapshot.attachmentRefs ?? []).filter(
    (attachment) =>
      attachment.purpose === "form" && attachment.fieldKey !== null,
  );
  for (const requirement of policy?.documentFields ?? []) {
    const count = formAttachments.filter(
      (attachment) => attachment.fieldKey === requirement.fieldKey,
    ).length;
    if (requirement.required && count < requirement.minFiles) {
      return {
        outcome: "handoff",
        message: `Dokumen wajib ${requirement.label} belum tersedia.`,
        mutationActionId: null,
      };
    }
  }

  const documents = await loadAttachmentDocuments({
    conversationId: input.conversationId,
    attachmentIds: formAttachments.map(
      (attachment) => attachment.attachmentId,
    ),
  });
  try {
    const byId = new Map(documents.map((document) => [document.id, document]));
    for (const attachment of formAttachments) {
      if (!attachment.fieldKey || !(attachment.fieldKey in schemaProperties)) {
        continue;
      }
      const document = byId.get(attachment.attachmentId);
      if (
        !document
        || document.checksum !== attachment.checksum
        || document.detectedMime !== attachment.detectedMime
        || document.byteSize !== attachment.byteSize
      ) {
        return {
          outcome: "handoff",
          message: "Integritas dokumen lampiran tidak dapat diverifikasi.",
          mutationActionId: null,
        };
      }
      argumentsForTool[attachment.fieldKey] = {
        data: Buffer.from(document.bytes).toString("base64"),
        sha256: document.checksum,
        filename: document.displayName,
        mime_type: document.detectedMime,
      };
    }

    const result = await callRuntimeMcpToolForServerParsing({
      institutionId: tool.institutionId ?? input.live.institutionId,
      toolName: tool.name,
      input: argumentsForTool,
      mutation: true,
      confirmed: true,
      idempotencyKey,
    });

    if (result.status === "unknown") {
      return {
        outcome: "handoff",
        message:
          "Hasil pengajuan belum dapat dipastikan. Petugas perlu memverifikasi sebelum pengiriman ulang.",
        mutationActionId: idempotencyKey,
      };
    }
    if (result.status !== "success") {
      return {
        outcome: "handoff",
        message: "Pengajuan belum berhasil dikirim. Silakan periksa data atau coba lagi nanti.",
        mutationActionId: null,
      };
    }

    const envelope = structuredEnvelope(result.result);
    if (!envelope || envelope.success !== true) {
      return {
        outcome: "handoff",
        message: "Sistem instansi belum menerima pengajuan. Silakan periksa data Anda.",
        mutationActionId: null,
      };
    }

    const reference = safeReference(envelope);
    return {
      outcome: "submitted",
      message: reference
        ? `Pengajuan berhasil dikirim. Nomor referensi Anda: ${reference}.`
        : "Pengajuan berhasil dikirim ke sistem instansi.",
      mutationActionId: idempotencyKey,
    };
  } finally {
    for (const document of documents) document.bytes.fill(0);
  }
}
