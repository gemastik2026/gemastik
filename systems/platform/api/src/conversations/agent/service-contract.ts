import { z } from "zod";

export const operationClassSchema = z.enum(["read", "draft", "transaction", "unknown"]);
export type OperationClass = z.infer<typeof operationClassSchema>;
export const publishedOperationClassSchema = z.enum(["read", "draft", "transaction"]);
export type PublishedOperationClass = z.infer<typeof publishedOperationClassSchema>;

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

const ROLE_CLASS: Record<OperationRole, PublishedOperationClass> = {
  read: "read",
  status: "read",
  reconciliation: "read",
  validation: "draft",
  draft: "draft",
  submission: "transaction",
};

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/;

function declaredRole(metadata: Record<string, unknown>): OperationRole | null {
  const parsed = operationRoleSchema.safeParse(metadata[META_OPERATION_ROLE]);
  return parsed.success ? parsed.data : null;
}

function declaredClass(metadata: Record<string, unknown>): OperationClass | null {
  const parsed = operationClassSchema.safeParse(metadata[META_OPERATION_CLASS]);
  return parsed.success ? parsed.data : null;
}

export function classifyTool(input: {
  name: string;
  metadata?: Record<string, unknown> | undefined;
}): OperationClass {
  const declared = declaredClass(input.metadata ?? {});
  return declared ?? "unknown";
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

export type ToolContractInput = {
  name: string;
  metadata: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  operationClass?: OperationClass | undefined;
};

export function validateToolContract(input: ToolContractInput): string[] {
  const issues: string[] = [];
  if (!TOOL_NAME_PATTERN.test(input.name)) issues.push("tool_name_invalid");

  const metadataClass = declaredClass(input.metadata);
  if (!metadataClass || metadataClass === "unknown") {
    issues.push("operation_class_missing_or_unknown");
  }
  if (
    input.operationClass !== undefined &&
    metadataClass !== null &&
    input.operationClass !== metadataClass
  ) {
    issues.push("operation_class_mismatch");
  }
  const role = declaredRole(input.metadata);
  if (!role) issues.push("operation_role_missing_or_invalid");

  const effectiveClass =
    metadataClass && metadataClass !== "unknown"
      ? metadataClass
      : input.operationClass && input.operationClass !== "unknown"
        ? input.operationClass
        : null;
  if (role && effectiveClass && ROLE_CLASS[role] !== effectiveClass) {
    issues.push("operation_class_role_mismatch");
  }

  if (typeof input.inputSchema !== "object" || Array.isArray(input.inputSchema)) {
    issues.push("input_schema_invalid");
  } else {
    if ("type" in input.inputSchema && input.inputSchema["type"] !== "object") {
      issues.push("input_schema_not_object");
    }
    if (
      "properties" in input.inputSchema &&
      (typeof input.inputSchema["properties"] !== "object" ||
        input.inputSchema["properties"] === null ||
        Array.isArray(input.inputSchema["properties"]))
    ) {
      issues.push("input_schema_properties_invalid");
    }
  }

  if (effectiveClass === "transaction") {
    const review = readReviewMetadata(input.metadata);
    if (!review) issues.push("review_metadata_missing_or_invalid");
    const validationTool = readStringMetadata(input.metadata, META_VALIDATION_TOOL);
    const reconcileTool = readStringMetadata(input.metadata, META_RECONCILE_TOOL);
    if (!validationTool) issues.push("validation_tool_missing");
    if (!reconcileTool) issues.push("reconcile_tool_missing");
    if (validationTool && !TOOL_NAME_PATTERN.test(validationTool)) {
      issues.push("validation_tool_invalid");
    }
    if (reconcileTool && !TOOL_NAME_PATTERN.test(reconcileTool)) {
      issues.push("reconcile_tool_invalid");
    }
    const rawPolicy = input.metadata[META_DOCUMENT_POLICY];
    if (rawPolicy !== undefined) {
      const parsedPolicy = documentPolicySchema.safeParse(rawPolicy);
      if (!parsedPolicy.success) {
        issues.push("document_policy_invalid");
      } else if (review) {
        for (const document of review.documents) {
          if (!Object.hasOwn(parsedPolicy.data, document.fieldKey)) {
            issues.push(`document_policy_missing:${document.fieldKey}`);
          }
        }
        if (review.draftShape === "flat") {
          const properties =
            input.inputSchema["properties"] &&
            typeof input.inputSchema["properties"] === "object" &&
            !Array.isArray(input.inputSchema["properties"])
              ? (input.inputSchema["properties"] as Record<string, unknown>)
              : {};
          for (const key of Object.keys(parsedPolicy.data)) {
            if (!Object.hasOwn(properties, key)) {
              issues.push(`document_policy_unknown_field:${key}`);
            }
          }
        }
      }
    } else if (review && review.documents.length > 0) {
      issues.push("document_policy_missing");
    }
  }

  if (effectiveClass === "read" || effectiveClass === "draft") {
    if (readReviewMetadata(input.metadata)) issues.push("review_metadata_not_allowed");
    if (readStringMetadata(input.metadata, META_VALIDATION_TOOL)) {
      issues.push("validation_tool_not_allowed");
    }
  }

  return issues;
}

export function validateToolReferences(
  tools: Array<{
    name: string;
    operationClass: OperationClass;
    operationRole?: string | null | undefined;
    validationTool?: string | null | undefined;
    reconcileTool?: string | null | undefined;
  }>,
): Array<{ name: string; issues: string[] }> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const issues = new Map<string, string[]>();
  const add = (name: string, issue: string) => {
    const list = issues.get(name) ?? [];
    list.push(issue);
    issues.set(name, list);
  };
  for (const tool of tools) {
    if (tool.operationClass === "transaction") {
      if (tool.validationTool) {
        const validation = byName.get(tool.validationTool);
        if (!validation) add(tool.name, "validation_tool_not_found");
        else if (validation.operationClass !== "draft") {
          add(tool.name, "validation_tool_not_draft");
        }
      }
      if (tool.reconcileTool) {
        const reconcile = byName.get(tool.reconcileTool);
        if (!reconcile) add(tool.name, "reconcile_tool_not_found");
        else if (reconcile.operationClass !== "read") {
          add(tool.name, "reconcile_tool_not_read");
        }
      }
    }
  }
  return [...issues].map(([name, list]) => ({ name, issues: list }));
}

export function valueAtPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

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

export function draftInputSchema(input: {
  toolName: string;
  inputSchema: Record<string, unknown>;
  documentPolicy: DocumentPolicy;
  draftShape: "flat" | "payload_documents";
}): Record<string, unknown> {
  const schema = structuredClone(input.inputSchema) as {
    type?: unknown | undefined;
    properties?: Record<string, unknown> | undefined;
    required?: unknown | undefined;
    additionalProperties?: unknown | undefined;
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
    properties["payload"] = {
      type: "object",
      additionalProperties: true,
      description: "Isian draf yang sudah dikumpulkan dari warga.",
    };
  }

  properties["attachments"] = {
    type: "array",
    maxItems: 12,
    description:
      "Pasangan lampiran percakapan dan kolom dokumen yang dipilih warga. Setiap attachmentId harus berasal dari konteks lampiran yang diberikan dan fieldKey harus ada pada dokumen wajib layanan.",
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

  schema.required = [...new Set(required)];
  schema.additionalProperties = false;
  schema["title"] = `Draf ${input.toolName}`;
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

export function documentPolicyIssues(input: {
  policy: DocumentPolicy;
  fieldKey: string;
  displayName: string;
  detectedMime: string;
  byteSize: number;
}): string[] {
  if (!Object.hasOwn(input.policy, input.fieldKey)) return [];
  const policy = input.policy[input.fieldKey];
  if (!policy) throw new Error("Missing policy");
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
