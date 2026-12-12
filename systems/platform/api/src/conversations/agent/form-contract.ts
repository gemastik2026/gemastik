import { z } from "zod";
import { humanizeFieldKey, type DocumentPolicy, type ReviewMetadata } from "./service-contract";

/**
 * Optional display metadata published by an institution MCP server under
 * `gov.gemastik/form`. Version 1 describes grouping, hints, control types and
 * which fields the platform may offer AI writing help for.
 *
 * Unknown display hints are ignored on purpose: a newer institution server may
 * publish a hint this platform does not understand yet, but the rest of the
 * service must keep working. A missing or ambiguous required field mapping
 * disables the form instead of guessing, so the existing chat flow stays in
 * charge.
 */
export const FORM_META = "gov.gemastik/form";
export const META_FORM_UI_RESOURCE = "gov.gemastik/formUiResource";

export const formControlSchema = z.enum([
  "text",
  "textarea",
  "select",
  "email",
  "tel",
  "number",
  "date",
  "checkbox",
]);
export type FormControl = z.infer<typeof formControlSchema>;

export const formAiActionSchema = z.enum(["draft", "formalize", "shorten", "explain"]);
export type FormAiAction = z.infer<typeof formAiActionSchema>;

export type FormFieldDefinition = {
  path: string;
  label: string;
  group: string;
  control: FormControl;
  required: boolean;
  options: Array<{ value: string; label: string }>;
  hint: string | null;
  maxLength: number | null;
  aiHelp: FormAiAction[];
  /**
   * Institution policy for AI writes. Defaults to true for metadata that does
   * not declare it, including drafts created before the policy existed.
   */
  aiWritable: boolean;
  /** Identity or other sensitive value: withheld from general model context. */
  secret: boolean;
  readOnly: boolean;
};

export type FormGroupDefinition = {
  id: string;
  label: string;
  description: string | null;
};

export type FormDocumentDefinition = {
  fieldKey: string;
  label: string;
  group: string;
  required: boolean;
  formats: string[];
  maxBytes: number;
  hint: string | null;
  /** Reading the document for the model needs a separate citizen consent. */
  aiRead: boolean;
};

export type FormDefinition = {
  schemaVersion: 1;
  serviceName: string;
  action: string;
  groups: FormGroupDefinition[];
  fields: FormFieldDefinition[];
  documents: FormDocumentDefinition[];
  aiHelp: boolean;
  /** Optional MCP Apps resource for a bespoke form UI. */
  uiResource: string | null;
};

type FormHint = {
  path: string;
  group: string | null;
  label: string | null;
  hint: string | null;
  control: FormControl | null;
  options: Array<{ value: string; label: string }>;
  aiHelp: FormAiAction[];
  aiWritable: boolean | null;
  secret: boolean | null;
  readOnly: boolean | null;
};

export type FormContract = {
  schemaVersion: 1;
  groups: FormGroupDefinition[];
  fields: FormHint[];
  documents: Array<{
    fieldKey: string;
    group: string | null;
    hint: string | null;
    aiRead: boolean;
  }>;
  aiHelp: boolean;
};

const DEFAULT_GROUP = "detail";
const DEFAULT_GROUP_LABEL = "Detail layanan";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, max) : null;
}

function optionList(value: unknown): Array<{ value: string; label: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry) => {
      if (typeof entry === "string" && entry.length > 0 && entry.length <= 200) {
        return [{ value: entry, label: humanizeFieldKey(entry) }];
      }
      const item = record(entry);
      const optionValue = text(item?.value, 200);
      if (!optionValue) return [];
      return [
        { value: optionValue, label: text(item?.label, 200) ?? humanizeFieldKey(optionValue) },
      ];
    })
    .slice(0, 50);
}

function aiActions(value: unknown): FormAiAction[] {
  if (!Array.isArray(value)) return [];
  const parsed = value.flatMap((entry) => {
    const result = formAiActionSchema.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  return [...new Set(parsed)];
}

function control(value: unknown): FormControl | null {
  const parsed = formControlSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function readFormUiResource(metadata: Record<string, unknown>): string | null {
  const explicit = metadata[META_FORM_UI_RESOURCE];
  if (typeof explicit === "string" && explicit.startsWith("ui://")) return explicit;
  const ui = metadata.ui;
  if (ui && typeof ui === "object" && !Array.isArray(ui)) {
    const resourceUri = (ui as { resourceUri?: unknown }).resourceUri;
    if (typeof resourceUri === "string" && resourceUri.startsWith("ui://")) return resourceUri;
  }
  const slash = metadata["ui/resourceUri"];
  if (typeof slash === "string" && slash.startsWith("ui://")) return slash;
  return null;
}

/**
 * Parse loosely and sanitize. A malformed metadata block returns null so the
 * service falls back to the chat flow instead of showing a partial form.
 */
export function readFormContract(metadata: Record<string, unknown>): FormContract | null {
  const raw = record(metadata[FORM_META]);
  if (!raw) return null;
  if (raw.schemaVersion !== 1) return null;

  const groups = (Array.isArray(raw.groups) ? raw.groups : [])
    .flatMap((entry) => {
      const item = record(entry);
      const id = text(item?.id, 80);
      if (!id || !/^[a-z][a-z0-9_-]*$/.test(id)) return [];
      return [
        {
          id,
          label: text(item?.label, 120) ?? humanizeFieldKey(id),
          description: text(item?.description, 500),
        },
      ];
    })
    .slice(0, 20);
  const groupIds = new Set(groups.map((group) => group.id));

  const fields = (Array.isArray(raw.fields) ? raw.fields : [])
    .flatMap((entry) => {
      const item = record(entry);
      const path = text(item?.path, 200);
      if (!path) return [];
      const group = text(item?.group, 80);
      return [
        {
          path,
          group: group && groupIds.has(group) ? group : null,
          label: text(item?.label, 120),
          hint: text(item?.hint, 500),
          control: control(item?.control),
          options: optionList(item?.options),
          aiHelp: aiActions(item?.aiHelp),
          aiWritable:
            typeof item?.aiWritable === "boolean" ? item.aiWritable : null,
          secret: typeof item?.secret === "boolean" ? item.secret : null,
          readOnly: typeof item?.readOnly === "boolean" ? item.readOnly : null,
        },
      ];
    })
    .slice(0, 100);

  const documents = (Array.isArray(raw.documents) ? raw.documents : [])
    .flatMap((entry) => {
      const item = record(entry);
      const fieldKey = text(item?.fieldKey, 80);
      if (!fieldKey) return [];
      const group = text(item?.group, 80);
      return [
        {
          fieldKey,
          group: group && groupIds.has(group) ? group : null,
          hint: text(item?.hint, 500),
          aiRead: item?.aiRead === true,
        },
      ];
    })
    .slice(0, 30);

  return {
    schemaVersion: 1,
    groups,
    fields,
    documents,
    aiHelp: raw.aiHelp !== false,
  };
}

type JsonSchema = {
  type?: unknown;
  properties?: Record<string, unknown>;
  required?: unknown;
  items?: unknown;
  maxLength?: unknown;
  enum?: unknown;
};

function schemaAtPath(
  inputSchema: Record<string, unknown>,
  path: string,
  nested: boolean,
): { schema: JsonSchema; propertyKey: string } | null {
  let current: JsonSchema = inputSchema;
  const segments = path.split(".");
  // A payload-documents draft keeps citizen fields under `payload`. Metadata
  // paths stay relative to the citizen payload so they do not change if the
  // institution renames the wrapper.
  if (nested) {
    const payload = record(current.properties?.payload);
    if (!payload) return null;
    current = payload;
  }
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const properties = record(current.properties);
    const next = properties?.[segment];
    const nextRecord = record(next);
    if (!nextRecord) return null;
    if (index === segments.length - 1) {
      return { schema: nextRecord, propertyKey: segment };
    }
    current = nextRecord;
  }
  return null;
}

function requiredPaths(inputSchema: Record<string, unknown>, nested: boolean): string[] {
  let current: JsonSchema = inputSchema;
  if (nested) {
    const payload = record(current.properties?.payload);
    if (!payload) return [];
    current = payload;
  }
  const required = Array.isArray(current.required)
    ? current.required.filter((entry): entry is string => typeof entry === "string")
    : [];
  const properties = record(current.properties) ?? {};
  const output = [...required];
  for (const [key, raw] of Object.entries(properties)) {
    const nestedSchema = record(raw);
    if (nestedSchema?.type !== "object" || required.includes(key)) continue;
    const nestedRequired = Array.isArray(nestedSchema.required)
      ? nestedSchema.required.filter((entry): entry is string => typeof entry === "string")
      : [];
    for (const child of nestedRequired) {
      if (record(nestedSchema.properties)?.[child]) output.push(`${key}.${child}`);
    }
  }
  return output;
}

const INTERNAL_FIELDS = new Set([
  "idempotency_key",
  "attachments",
  "documents",
  "payload",
  "config",
]);

function controlFor(input: {
  schema: JsonSchema;
  hint: FormHint | undefined;
  label: string;
}): FormControl {
  if (input.hint?.control) return input.hint.control;
  if (Array.isArray(input.schema.properties?.options) || input.schema.type === "boolean") {
    return "checkbox";
  }
  const path = input.hint?.path ?? "";
  if (/(^|_)(email|surel)($|_)/.test(path)) return "email";
  if (/(^|_)(telpon|telepon|phone|hp|whatsapp)($|_)/.test(path)) return "tel";
  if (
    /(^|_)(nik|nib|nomor|number|jumlah|usia|tahun)($|_)/.test(path) &&
    input.schema.type === "number"
  ) {
    return "number";
  }
  if (input.schema.type === "number" || input.schema.type === "integer") return "number";
  if (
    input.label.length > 40 ||
    /(alamat|rincian|alasan|tujuan|kasus|uraian|keterangan)/.test(path)
  ) {
    return "textarea";
  }
  return "text";
}

function schemaOptions(schema: JsonSchema): string[] {
  const values = Array.isArray(schema.enum) ? schema.enum : [];
  return values.filter((entry): entry is string => typeof entry === "string").slice(0, 50);
}

/**
 * Build the display contract from the institution tool schema. Returns null
 * when a required citizen field cannot be located in the schema, which means
 * the platform cannot promise a complete form and the chat flow must remain
 * the only path.
 */
export function formDefinitionForTool(input: {
  toolName: string;
  inputSchema: Record<string, unknown>;
  documentPolicy: DocumentPolicy;
  review: ReviewMetadata | null;
  contract: FormContract | null;
  uiResource: string | null;
}): FormDefinition | null {
  if (!input.contract || input.contract.fields.length === 0) return null;
  const review = input.review;
  const nested = review?.draftShape === "payload_documents";
  const required = new Set(requiredPaths(input.inputSchema, nested));
  const documentKeys = new Set(Object.keys(input.documentPolicy));
  const knownPaths = new Set<string>();

  for (const hint of input.contract.fields) {
    const resolved = schemaAtPath(input.inputSchema, hint.path, nested);
    if (!resolved) continue;
    knownPaths.add(hint.path);
  }

  // A required field that is neither a document nor a mappable citizen field
  // makes the form ambiguous. Internal server arguments are excluded.
  const unmappedRequired = [...required].filter(
    (path) =>
      !INTERNAL_FIELDS.has(path.split(".").at(-1) ?? path) &&
      !INTERNAL_FIELDS.has(path.split(".")[0] ?? path) &&
      !documentKeys.has(path) &&
      !documentKeys.has(path.split(".")[0] ?? path) &&
      !knownPaths.has(path) &&
      hasLeafSchema(input.inputSchema, path, nested),
  );
  if (unmappedRequired.length > 0) return null;

  const groupsById = new Map(input.contract.groups.map((group) => [group.id, group]));
  const groupOrder = input.contract.groups.map((group) => group.id);
  if (!groupsById.has(DEFAULT_GROUP)) {
    groupsById.set(DEFAULT_GROUP, {
      id: DEFAULT_GROUP,
      label: DEFAULT_GROUP_LABEL,
      description: null,
    });
    groupOrder.push(DEFAULT_GROUP);
  }

  const fields = input.contract.fields.flatMap((hint) => {
    const resolved = schemaAtPath(input.inputSchema, hint.path, nested);
    if (!resolved) return [];
    const label =
      hint.label ??
      review?.fields.find((field) => field.path === hint.path)?.label ??
      humanizeFieldKey(hint.path);
    const group = hint.group ?? groupFor(input.contract?.fields ?? [], hint.path) ?? DEFAULT_GROUP;
    const optionsFromSchema = schemaOptions(resolved.schema);
    const options =
      hint.options.length > 0
        ? hint.options
        : optionsFromSchema.length > 0
          ? optionsFromSchema.map((value) => ({ value, label: humanizeFieldKey(value) }))
          : [];
    const definition: FormFieldDefinition = {
      path: hint.path,
      label,
      group,
      control:
        options.length > 0 && hint.control !== "textarea"
          ? "select"
          : controlFor({
              schema: resolved.schema,
              hint,
              label,
            }),
      required: required.has(hint.path),
      options,
      hint: hint.hint,
      maxLength: typeof resolved.schema.maxLength === "number" ? resolved.schema.maxLength : null,
      aiHelp: hint.aiHelp.length > 0 ? hint.aiHelp : ["draft", "formalize", "shorten", "explain"],
      aiWritable: hint.aiWritable ?? true,
      secret: hint.secret ?? SECRET_PATH_PATTERN.test(hint.path),
      readOnly: hint.readOnly ?? false,
    };
    if (definition.control === "select" && definition.options.length === 0) {
      return [{ ...definition, control: "text" as const }];
    }
    return [definition];
  });

  if (fields.length === 0) return null;
  // A select control must carry at least one option; otherwise the field is
  // rendered as text so citizens are never shown an empty dropdown.
  const cleanFields = fields.map((field) =>
    field.control === "select" && field.options.length === 0
      ? { ...field, control: "text" as const }
      : field,
  );

  const usedGroups = new Set(cleanFields.map((field) => field.group));
  const documents = Object.entries(input.documentPolicy).flatMap(([fieldKey, policy]) => {
    const hint = input.contract?.documents.find((entry) => entry.fieldKey === fieldKey);
    const descriptor = review?.documents.find((entry) => entry.fieldKey === fieldKey);
    const group = hint?.group ?? "dokumen";
    usedGroups.add(group);
    return [
      {
        fieldKey,
        label: descriptor?.label ?? humanizeFieldKey(fieldKey),
        group,
        required: policy.required,
        formats: policy.format,
        maxBytes: policy.maxBytes,
        hint: hint?.hint ?? null,
        aiRead: hint?.aiRead ?? false,
      },
    ];
  });
  if (documents.length > 0) {
    if (!groupsById.has("dokumen")) {
      groupsById.set("dokumen", { id: "dokumen", label: "Dokumen", description: null });
      groupOrder.push("dokumen");
    }
  }

  const groups = groupOrder.flatMap((groupId) => {
    const group = groupsById.get(groupId);
    if (!group || !usedGroups.has(groupId)) return [];
    return [group];
  });

  return {
    schemaVersion: 1,
    serviceName: review?.serviceName ?? humanizeFieldKey(input.toolName.split(".").at(-1) ?? ""),
    action: review?.action ?? "Kirim pengajuan",
    groups,
    fields: cleanFields,
    documents,
    aiHelp: input.contract.aiHelp,
    uiResource: input.uiResource,
  };
}

const SECRET_PATH_PATTERN = /(^|_)(nik|kk|paspor|passport|npwp|nib|akta|ibu|ayah)($|_)/i;

function groupFor(hints: FormHint[], path: string): string | null {
  const topLevel = path.split(".").at(0) ?? path;
  return hints.find((hint) => hint.path === topLevel)?.group ?? null;
}

function hasLeafSchema(
  inputSchema: Record<string, unknown>,
  path: string,
  nested: boolean,
): boolean {
  return schemaAtPath(inputSchema, path, nested) !== null;
}
