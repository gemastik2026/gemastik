import { z } from "zod";

/**
 * Operation classes describe what the platform is allowed to do with a tool
 * discovered from an institution MCP server.
 *
 * - `read` never mutates institution state and may be exposed to the model.
 * - `draft` validates or prepares a draft and never commits a transaction.
 * - `transaction` mutates institution state and always requires the platform
 *   review gate before dispatch.
 * - `unknown` is held back from direct execution until an operator verifies it.
 */
export const operationClassSchema = z.enum(["read", "draft", "transaction", "unknown"]);
export type OperationClass = z.infer<typeof operationClassSchema>;

export const operationRoleSchema = z.enum([
  "read",
  "validation",
  "draft",
  "submission",
  "reconciliation",
  "status",
]);
export type OperationRole = z.infer<typeof operationRoleSchema>;

export const reviewFieldSchema = z
  .object({
    path: z.string().min(1).max(200),
    label: z.string().min(1).max(120),
  })
  .strict();
export type ReviewField = z.infer<typeof reviewFieldSchema>;

export const reviewDocumentSchema = z
  .object({
    fieldKey: z.string().min(1).max(80),
    label: z.string().min(1).max(120),
    required: z.boolean().default(false),
  })
  .strict();
export type ReviewDocument = z.infer<typeof reviewDocumentSchema>;

export const reviewMetadataSchema = z
  .object({
    schemaVersion: z.literal(1),
    serviceName: z.string().min(1).max(200),
    action: z.string().min(1).max(120),
    consequence: z.string().min(1).max(1_000),
    draftShape: z.enum(["flat", "payload_documents"]).default("flat"),
    fields: z.array(reviewFieldSchema).max(100).default([]),
    documents: z.array(reviewDocumentSchema).max(30).default([]),
    expiresInSeconds: z.number().int().min(60).max(86_400).default(1_800),
  })
  .strict();
export type ReviewMetadata = z.infer<typeof reviewMetadataSchema>;

export const documentPolicySchema = z.record(
  z.string().min(1).max(80),
  z
    .object({
      required: z.boolean().default(false),
      format: z.array(z.string().min(1).max(20)).max(20).default([]),
      maxBytes: z
        .number()
        .int()
        .positive()
        .max(50 * 1024 * 1024)
        .default(5 * 1024 * 1024),
    })
    .strict(),
);
export type DocumentPolicy = z.infer<typeof documentPolicySchema>;

export const META_OPERATION_ROLE = "gov.gemastik/operationRole";
export const META_OPERATION_CLASS = "gov.gemastik/operationClass";
export const META_VALIDATION_TOOL = "gov.gemastik/validationTool";
export const META_RECONCILE_TOOL = "gov.gemastik/reconcileTool";
export const META_DOCUMENT_POLICY = "gov.gemastik/documentPolicy";
export const META_REVIEW = "gov.gemastik/review";

const MUTATION_PATTERN =
  /(^|[._])(create|update|delete|submit|cancel|approve|reject|verify|remove|patch|replace|purge)_/i;
const DRAFT_PATTERN = /(^|[._])(validate|draft|preview|prepare|check)_/i;
const READ_PATTERN = /(^|[._])(list|get|search|lookup|status|statistics|read|describe)_/i;

export function isMutationTool(name: string): boolean {
  return MUTATION_PATTERN.test(name);
}

function declaredRole(metadata: Record<string, unknown>): OperationRole | null {
  const parsed = operationRoleSchema.safeParse(metadata[META_OPERATION_ROLE]);
  return parsed.success ? parsed.data : null;
}

function declaredClass(metadata: Record<string, unknown>): OperationClass | null {
  const parsed = operationClassSchema.safeParse(metadata[META_OPERATION_CLASS]);
  return parsed.success ? parsed.data : null;
}

/**
 * Resolve an operation class from explicit server metadata first, then from
 * role metadata and annotations, and only then from the legacy name pattern.
 * The pattern-based fallback exists for connections discovered before the
 * operation-class contract was introduced.
 */
export function classifyTool(input: {
  name: string;
  metadata?: Record<string, unknown>;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}): OperationClass {
  const metadata = input.metadata ?? {};
  const explicit = declaredClass(metadata);
  if (explicit) return explicit;

  const role = declaredRole(metadata);
  if (role === "read" || role === "status") return "read";
  if (role === "validation" || role === "draft") return "draft";
  if (role === "submission") return "transaction";
  if (role === "reconciliation") return "read";

  if (input.readOnlyHint === true && input.destructiveHint !== true) return "read";
  if (DRAFT_PATTERN.test(input.name)) return "draft";
  if (isMutationTool(input.name) || input.destructiveHint === true) return "transaction";
  if (READ_PATTERN.test(input.name)) return "read";
  return "unknown";
}

export function readReviewMetadata(metadata: Record<string, unknown>): ReviewMetadata | null {
  const parsed = reviewMetadataSchema.safeParse(metadata[META_REVIEW]);
  return parsed.success ? parsed.data : null;
}

export function readDocumentPolicy(metadata: Record<string, unknown>): DocumentPolicy {
  const parsed = documentPolicySchema.safeParse(metadata[META_DOCUMENT_POLICY]);
  return parsed.success ? parsed.data : {};
}

export function readStringMetadata(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Resolve a dotted path in a draft without evaluating arbitrary expressions. */
export function valueAtPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Flatten a validated draft into ordered, labelled review fields. */
export function reviewFields(input: {
  metadata: ReviewMetadata;
  payload: Record<string, unknown>;
}): Array<{ fieldKey: string; label: string; value: string }> {
  const declared = input.metadata.fields.map((field) => ({
    fieldKey: field.path,
    label: field.label,
    value: formatReviewValue(valueAtPath(input.payload, field.path)),
  }));
  if (declared.length > 0) {
    return declared.filter((field) => field.value.length > 0);
  }
  return Object.entries(input.payload)
    .filter(([key]) => key !== "documents" && key !== "attachments")
    .flatMap(([key, value]) => {
      const formatted = formatReviewValue(value);
      return formatted.length > 0
        ? [{ fieldKey: key, label: humanizeFieldKey(key), value: formatted }]
        : [];
    });
}

function formatReviewValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => formatReviewValue(item))
      .filter((item) => item.length > 0)
      .join(", ");
  }
  return JSON.stringify(value);
}

export function humanizeFieldKey(value: string): string {
  return value
    .replaceAll(".", " · ")
    .replaceAll("_", " ")
    .replace(/^[a-z]/, (character) => character.toUpperCase());
}

/**
 * Build the JSON schema for the platform-side draft tool. File arguments and
 * the idempotency key stay in the host path; the model only selects chat
 * attachments through `attachments`.
 */
export function draftInputSchema(input: {
  toolName: string;
  inputSchema: Record<string, unknown>;
  documentPolicy: DocumentPolicy;
  draftShape: "flat" | "payload_documents";
}): Record<string, unknown> {
  const schema = structuredClone(input.inputSchema) as {
    type?: unknown;
    properties?: Record<string, unknown>;
    required?: unknown;
    additionalProperties?: unknown;
    [key: string]: unknown;
  };
  if (!schema.properties || typeof schema.properties !== "object") {
    schema.properties = {};
  }
  const properties = schema.properties;
  const documentKeys = new Set(Object.keys(input.documentPolicy));
  const removed = new Set<string>(["idempotency_key"]);
  for (const key of documentKeys) removed.add(key);
  if (input.draftShape === "payload_documents") {
    removed.add("documents");
    removed.add("payload");
  }
  for (const key of removed) Reflect.deleteProperty(properties, key);
  if (input.draftShape === "payload_documents") {
    properties.payload = {
      type: "object",
      additionalProperties: true,
      description: "Isian draf yang sudah dikumpulkan dari warga.",
    };
  }

  properties.attachments = {
    type: "array",
    maxItems: 12,
    description:
      "Lampiran percakapan yang dipilih warga. Hanya berkas yang tercantum di sini yang boleh dibagikan ke instansi.",
    items: {
      type: "object",
      properties: {
        attachmentId: { type: "string", format: "uuid" },
        fieldKey: {
          type: "string",
          enum: documentKeys.size > 0 ? [...documentKeys] : ["dokumen_pendukung"],
        },
      },
      required: ["attachmentId", "fieldKey"],
      additionalProperties: false,
    },
  };
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === "string" && !removed.has(key))
    : [];
  // `payload` stays optional because the model may send the same fields at the
  // top level. Both shapes are merged by the runtime before validation.
  schema.required = [...new Set(required)];
  schema.additionalProperties = false;
  schema.title = `Draf ${input.toolName}`;
  return schema;
}

export function documentsFromAttachments(input: {
  policy: DocumentPolicy;
  attachments: Array<{ fieldKey: string; attachmentId: string }>;
}): Array<{ fieldKey: string; attachmentId: string }> {
  const byField = new Map<string, { fieldKey: string; attachmentId: string }>();
  for (const attachment of input.attachments) {
    if (!(attachment.fieldKey in input.policy)) continue;
    byField.set(attachment.fieldKey, attachment);
  }
  return [...byField.values()];
}

/**
 * Check a chosen chat attachment against the institution's document policy.
 * The returned messages name the file and field so the agent can ask the
 * citizen to replace the right document.
 */
export function documentPolicyIssues(input: {
  policy: DocumentPolicy;
  fieldKey: string;
  displayName: string;
  detectedMime: string;
  byteSize: number;
}): string[] {
  if (!Object.hasOwn(input.policy, input.fieldKey)) return [];
  const policy = input.policy[input.fieldKey];
  const extension = input.displayName.toLowerCase().split(".").at(-1) ?? "";
  const mime = input.detectedMime.toLowerCase();
  const format = policy.format.map((value) => value.toLowerCase());
  const formatMatches =
    format.length === 0 ||
    format.includes(extension) ||
    format.some(
      (value) =>
        (value === "pdf" && mime === "application/pdf") ||
        ((value === "jpeg" || value === "jpg") && mime === "image/jpeg") ||
        (value === "png" && mime === "image/png") ||
        (value === "docx" &&
          mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    );
  if (!formatMatches) {
    return [
      `${input.displayName} harus berformat ${policy.format.join("/")} untuk ${input.fieldKey}.`,
    ];
  }
  if (input.byteSize > policy.maxBytes) {
    return [
      `${input.displayName} melebihi batas ${String(
        Math.floor(policy.maxBytes / 1024 / 1024),
      )} MiB untuk ${input.fieldKey}.`,
    ];
  }
  return [];
}
