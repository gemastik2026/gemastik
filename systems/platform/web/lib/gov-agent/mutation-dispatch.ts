import "server-only";

import { Buffer } from "node:buffer";
import { callRuntimeMcpToolForServerParsing } from "@/lib/mcp/service";
import { loadAttachmentDocuments } from "./attachments/runtime";
import type { AttachmentRepository, PreparedAttachment } from "./attachments/repository";
import type { LiveGovAgent } from "./live-agent";
import { effectiveInformationRequestDocumentRequired } from "./information-request-policy";

export type MutationDispatchResult = {
  outcome: "submitted" | "validation_failed" | "handoff";
  message: string;
  ticketNumber?: string;
};

export type DispatchMutationFn = (input: {
  conversationId: string;
  live: LiveGovAgent;
  operation: string;
  arguments: Record<string, unknown>;
  confirmationId: string;
  reviewVersion: number;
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
  const candidates = [envelope, asRecord(envelope.data)].filter(
    (value): value is Record<string, unknown> => value !== null,
  );
  for (const candidate of candidates) {
    for (const key of ["ticket_number", "reference", "case_reference"]) {
      const value = candidate[key];
      if (typeof value !== "string") continue;
      const normalized = value.trim();
      if (
        normalized.length > 0
        && normalized.length <= 200
        && !/[\u0000-\u001f\u007f]/.test(normalized)
      ) {
        return normalized;
      }
    }
  }
  return null;
}

function validationFeedback(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const feedback = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
  if (!feedback) return null;
  return /validation|validasi|invalid|tidak valid|parameter|argument|argumen|required|wajib|schema|format|enum|field/i.test(feedback)
    ? feedback
    : null;
}

function validationDetailsFeedback(value: unknown): string | null {
  const details = asRecord(value);
  if (!details) return null;
  const fields = Array.isArray(details.fields)
    ? details.fields.filter((field): field is string => typeof field === "string").slice(0, 20)
    : [];
  const issues = Array.isArray(details.issues)
    ? details.issues.filter((issue): issue is string => typeof issue === "string").slice(0, 20)
    : [];
  const feedback = [...issues, ...(fields.length > 0 ? [`field: ${fields.join(", ")}`] : [])].join("; ");
  return validationFeedback(`MCP validation: ${feedback}`);
}

function envelopeValidationFeedback(envelope: Record<string, unknown>): string | null {
  const error = asRecord(envelope.error);
  if (error) {
    const code = typeof error.code === "string" ? error.code : "";
    const details = validationDetailsFeedback(error.details);
    if (details) return details;
    const message = validationFeedback(error.message);
    if (message && /validation|valid|invalid|parameter|argument|schema|field|format|enum/i.test(code + message)) {
      return message;
    }
    return /validation|invalid|parameter|argument|schema|field|format|enum/i.test(code)
      ? validationFeedback(error.message) ?? code.slice(0, 500)
      : null;
  }
  return validationFeedback(envelope.error);
}

function encodeDocumentForSchema(input: {
  schema: Record<string, unknown>;
  document: { bytes: Uint8Array; checksum: string; displayName: string; detectedMime: string; byteSize: number };
}): Record<string, unknown> {
  const properties = (input.schema.properties as Record<string, unknown> | undefined) ?? {};
  const base64 = Buffer.from(input.document.bytes).toString("base64");

  if (
    "data" in properties
    && "sha256" in properties
    && "mime_type" in properties
  ) {
    return {
      data: base64,
      sha256: input.document.checksum,
      filename: input.document.displayName,
      mime_type: input.document.detectedMime,
    };
  }

  return {
    contentBase64: base64,
    checksum: input.document.checksum,
    filename: input.document.displayName,
    mimeType: input.document.detectedMime,
    byteSize: input.document.byteSize,
  };
}

function documentArraySchema(properties: Record<string, unknown>): {
  key: string;
  schema: Record<string, unknown>;
} | null {
  for (const [key, rawSchema] of Object.entries(properties)) {
    const schema = asRecord(rawSchema);
    const items = asRecord(schema?.items);
    const itemProperties = asRecord(items?.properties);
    if (
      schema?.type === "array"
      && items?.type === "object"
      && itemProperties
      && ["field_key", "filename", "mime_type", "size_bytes"].every((field) => field in itemProperties)
    ) {
      return { key, schema: items };
    }
  }
  return null;
}

/**
 * Adds only the metadata needed by an institution validator for documents that
 * the platform has already prepared. The model-facing submit wrapper omits
 * managed document fields; this reconstructs the validator draft from the
 * discovered MCP schema and the persisted review, without interpreting any
 * business field or service name.
 */
export function buildValidationArguments(input: {
  live: LiveGovAgent;
  operation: string;
  arguments: Record<string, unknown>;
  preparedAttachments: PreparedAttachment[];
}): Record<string, unknown> {
  const tool = input.live.tools.find(
    (candidate) =>
      candidate.available
      && candidate.mutation
      && candidate.runtimeName === input.operation,
  );
  if (!tool || input.preparedAttachments.length === 0) {
    return { ...input.arguments };
  }

  const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  const managedDocumentArray = documentArraySchema(properties);
  if (!managedDocumentArray) return { ...input.arguments };

  const existing = Array.isArray(input.arguments[managedDocumentArray.key])
    ? input.arguments[managedDocumentArray.key] as unknown[]
    : [];
  const preparedFieldKeys = new Set(
    input.preparedAttachments.map((attachment) => attachment.fieldKey),
  );
  const citizenEntries = existing.filter((entry): entry is Record<string, unknown> => {
    const record = asRecord(entry);
    return record !== null && !preparedFieldKeys.has(
      typeof record.field_key === "string" ? record.field_key : "",
    );
  });
  const preparedEntries = input.preparedAttachments.map((attachment) => {
    const itemProperties = asRecord(managedDocumentArray.schema.properties) ?? {};
    const entry: Record<string, unknown> = {};
    if ("field_key" in itemProperties) entry.field_key = attachment.fieldKey;
    if ("filename" in itemProperties) entry.filename = attachment.displayName;
    if ("mime_type" in itemProperties) entry.mime_type = attachment.detectedMime;
    if ("size_bytes" in itemProperties) entry.size_bytes = attachment.byteSize;
    return entry;
  });

  return {
    ...input.arguments,
    [managedDocumentArray.key]: [...citizenEntries, ...preparedEntries],
  };
}

function encodeDocumentArrayEntry(input: {
  schema: Record<string, unknown>;
  fieldKey: string;
  document: { bytes: Uint8Array; checksum: string; displayName: string; detectedMime: string; byteSize: number };
}): Record<string, unknown> {
  const properties = asRecord(input.schema.properties) ?? {};
  const entry: Record<string, unknown> = {};
  if ("field_key" in properties) entry.field_key = input.fieldKey;
  if ("filename" in properties) entry.filename = input.document.displayName;
  if ("mime_type" in properties) entry.mime_type = input.document.detectedMime;
  if ("size_bytes" in properties) entry.size_bytes = input.document.byteSize;
  if ("data" in properties && "sha256" in properties) {
    Object.assign(entry, encodeDocumentForSchema({ schema: input.schema, document: input.document }));
  }
  if (Object.keys(entry).length === 0) throw new Error("MCP_DOCUMENT_SCHEMA_UNSUPPORTED");
  return entry;
}

export function createDispatchMutationFn(
  repository: AttachmentRepository,
  overrides?: {
    loadAttachmentDocuments?: typeof loadAttachmentDocuments;
  },
): DispatchMutationFn {
  const loadDocs = overrides?.loadAttachmentDocuments ?? loadAttachmentDocuments;

  return async (input) => {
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
    const requiresDocumentReview = policies.some((policy) =>
      policy.documentFields.some((document) => document.required),
    );
    const locked = await repository.listPreparedAttachments({
      conversationId: input.conversationId,
      operation: input.operation,
      reviewVersion: input.reviewVersion,
      lockedOnly: true,
    });

    if (requiresDocumentReview && locked.length === 0) {
      throw new Error("DOCUMENT_REVIEW_NOT_LOCKED");
    }

    for (const prepared of locked) {
      if (prepared.lockedChecksum !== prepared.checksum || prepared.invalidatedAt !== null) {
        throw new Error("DOCUMENT_REVIEW_CHANGED");
      }
    }

    for (const policy of policies) {
      for (const doc of policy.documentFields) {
        const required = effectiveInformationRequestDocumentRequired({
          operation,
          fieldKey: doc.fieldKey,
          staticRequired: doc.required,
          arguments: input.arguments,
        });
        if (!required) continue;
        const count = locked.filter((entry) => entry.fieldKey === doc.fieldKey).length;
        if (count < Math.max(doc.minFiles, 1)) {
          throw new Error("DOCUMENT_POLICY_UNMET");
        }
      }
    }

    const attachmentIds = locked.map((entry) => entry.attachmentId);
    const documents = await loadDocs({
      conversationId: input.conversationId,
      attachmentIds,
    });

    try {
      const args: Record<string, unknown> = { ...input.arguments };
      const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      if ("idempotency_key" in properties) args.idempotency_key = input.confirmationId;
      if ("idempotencyKey" in properties) args.idempotencyKey = input.confirmationId;

      const managedDocumentArray = documentArraySchema(properties);
      const documentArrayEntries: Array<Record<string, unknown>> = [];

      for (const prepared of locked) {
        const document = documents.find((doc) => doc.id === prepared.attachmentId);
        if (!document) continue;
        const directFieldSchema = asRecord(properties[prepared.fieldKey]);
        if (directFieldSchema) {
          args[prepared.fieldKey] = encodeDocumentForSchema({
            schema: directFieldSchema,
            document,
          });
        } else if (managedDocumentArray) {
          documentArrayEntries.push(encodeDocumentArrayEntry({
            schema: managedDocumentArray.schema,
            fieldKey: prepared.fieldKey,
            document,
          }));
        } else {
          throw new Error("MCP_DOCUMENT_SCHEMA_UNSUPPORTED");
        }
      }

      if (managedDocumentArray) {
        const existing: unknown[] = Array.isArray(args[managedDocumentArray.key])
          ? args[managedDocumentArray.key] as unknown[]
          : [];
        const preparedFieldKeys = new Set(locked.map((prepared) => prepared.fieldKey));
        const citizenEntries = existing.filter((entry): entry is Record<string, unknown> => {
          const record = asRecord(entry);
          return record !== null && !preparedFieldKeys.has(
            typeof record.field_key === "string" ? record.field_key : "",
          );
        });
        args[managedDocumentArray.key] = [...citizenEntries, ...documentArrayEntries];
      }

      const result = await callRuntimeMcpToolForServerParsing({
        qualifiedName: tool.runtimeName,
        input: args,
        mutation: true,
        confirmed: true,
        idempotencyKey: input.confirmationId,
      });

      if (result.status === "error" && result.validationFeedback) {
        return {
          outcome: "validation_failed",
          message:
            `MCP_VALIDATION_ERROR: ${result.validationFeedback}. Perbaiki argumen berdasarkan umpan balik ini lalu coba kirim ulang; jangan nyatakan pengajuan berhasil.`,
        };
      }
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
        const feedback = envelope ? envelopeValidationFeedback(envelope) : null;
        if (feedback) {
          return {
            outcome: "validation_failed",
            message:
              `MCP_VALIDATION_ERROR: ${feedback}. Perbaiki argumen berdasarkan umpan balik ini lalu coba kirim ulang; jangan nyatakan pengajuan berhasil.`,
          };
        }
        return {
          outcome: "handoff",
          message:
            typeof envelope?.error === "string"
              ? `Pengajuan ditolak sistem instansi: ${envelope.error.slice(0, 200)}. Percakapan diteruskan ke petugas.`
              : "Jawaban sistem instansi tidak dikenali. Percakapan diteruskan ke petugas.",
        };
      }

      const reference = safeReference(envelope);
      if (!reference) {
        return {
          outcome: "handoff",
          message:
            "Sistem instansi mengembalikan hasil tanpa nomor tiket. Status pengajuan belum dapat dipastikan dan percakapan diteruskan ke petugas.",
        };
      }
      return {
        outcome: "submitted",
        ticketNumber: reference,
        message: `Pengajuan berhasil dikirim ke sistem instansi. Nomor tiket: ${reference}.`,
      };
    } finally {
      for (const document of documents) {
        document.bytes.fill(0);
      }
    }
  };
}
