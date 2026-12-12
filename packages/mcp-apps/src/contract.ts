import { z } from "zod";

/**
 * Institution-side contract for MCP Apps.
 *
 * `gov.gemastik/form` and `gov.gemastik/mcpApp` are local, versioned metadata.
 * They are deliberately not standard MCP Apps fields: the standard only carries
 * `_meta.ui.resourceUri` / `_meta.ui.visibility`, while these blocks let the
 * Gov-Agent host map a skill to its opener tool, view kind, and the operations
 * the model may ask an institution to perform.
 */

export const FORM_META = "gov.gemastik/form";
export const MCP_APP_META = "gov.gemastik/mcpApp";
export const FORM_UI_RESOURCE_META = "gov.gemastik/formUiResource";
export const DOCUMENT_POLICY_META = "gov.gemastik/documentPolicy";

export const APP_VIEWS = ["form", "search", "status"] as const;
export type AppView = (typeof APP_VIEWS)[number];

export type FormControl =
  "text" | "textarea" | "select" | "email" | "tel" | "number" | "date" | "checkbox";

export type FormAiAction = "draft" | "formalize" | "shorten" | "explain";

export type AppFieldOption =
  | string
  | {
      value: string;
      label?: string;
    };

export type AppFieldConfig = {
  key: string;
  label: string;
  type: string;
  required: boolean;
  pattern?: string;
  options?: readonly AppFieldOption[];
  optionLabels?: Readonly<Record<string, string>>;
  group?: string;
  hint?: string;
  control?: FormControl;
  aiHelp?: readonly FormAiAction[];
  aiWritable?: boolean;
  secret?: boolean;
  readOnly?: boolean;
  maxLength?: number;
};

export type AppDocumentConfig = {
  fieldKey: string;
  label: string;
  required: boolean;
  /** MIME types or short extensions such as `pdf`, `jpeg`, `png`. */
  format: readonly string[];
  maxBytes: number;
  group?: string;
  hint?: string;
  aiRead?: boolean;
};

export type AppGroupConfig = {
  id: string;
  label: string;
  description?: string;
};

export type AppFormConfig = {
  serviceName: string;
  action: string;
  fields: readonly AppFieldConfig[];
  documents: readonly AppDocumentConfig[];
  groups?: readonly AppGroupConfig[];
  aiHelp?: boolean;
};

export type FormMetadata = {
  schemaVersion: 1;
  serviceName: string;
  action: string;
  groups: AppGroupConfig[];
  fields: Array<{
    path: string;
    label: string;
    group: string;
    control: FormControl;
    hint?: string;
    options?: Array<{ value: string; label: string }>;
    aiHelp?: FormAiAction[];
    aiWritable?: boolean;
    secret?: boolean;
    readOnly?: boolean;
  }>;
  documents: Array<{
    fieldKey: string;
    label: string;
    group: string;
    hint?: string;
    aiRead?: boolean;
  }>;
  aiHelp?: boolean;
};

export type McpAppMetadata = {
  schemaVersion: 1;
  view: AppView;
  skillUri: string;
  openerTool: string;
  resourceUri: string;
  operations: {
    validate?: string;
    submit?: string;
    reconcile?: string;
    status?: string;
    search?: string;
    statistics?: string;
  };
  /** Explicit allowlist for app-only helper tools on the host connection. */
  appTools?: string[];
};

const DEFAULT_GROUP = "detail";
const DEFAULT_DOCUMENT_GROUP = "dokumen";

export function controlForField(field: AppFieldConfig): FormControl {
  if (field.control) return field.control;
  if (field.type === "select") return "select";
  if (field.type === "textarea") return "textarea";
  if (field.type === "date") return "date";
  if (field.type === "email") return "email";
  if (field.type === "tel") return "tel";
  if (field.type === "number") return "number";
  if (field.type === "checkbox" || field.type === "boolean") return "checkbox";
  return "text";
}

export function normalizeOptions(field: AppFieldConfig): Array<{ value: string; label: string }> {
  const options = field.options ?? [];
  return options.slice(0, 50).flatMap((option) => {
    const value = typeof option === "string" ? option : option.value;
    if (!value) return [];
    const explicit = typeof option === "string" ? undefined : option.label;
    const label =
      explicit ??
      field.optionLabels?.[value] ??
      value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    return [{ value, label }];
  });
}

function groupsFor(config: AppFormConfig): AppGroupConfig[] {
  const declared = (config.groups ?? []).flatMap((group) =>
    /^[a-z][a-z0-9_-]*$/.test(group.id)
      ? [
          {
            id: group.id,
            label: group.label,
            ...(group.description ? { description: group.description } : {}),
          },
        ]
      : [],
  );
  const byId = new Map(declared.map((group) => [group.id, group]));
  if (!byId.has(DEFAULT_GROUP)) {
    byId.set(DEFAULT_GROUP, { id: DEFAULT_GROUP, label: "Detail layanan" });
  }
  const usedDocumentGroup = config.documents.some(
    (document) => !(document.group && byId.has(document.group)),
  );
  if (usedDocumentGroup && !byId.has(DEFAULT_DOCUMENT_GROUP)) {
    byId.set(DEFAULT_DOCUMENT_GROUP, { id: DEFAULT_DOCUMENT_GROUP, label: "Dokumen" });
  }
  return [...byId.values()];
}

export function buildFormMetadata(config: AppFormConfig): FormMetadata {
  const groups = groupsFor(config);
  const groupIds = new Set(groups.map((group) => group.id));
  return {
    schemaVersion: 1,
    serviceName: config.serviceName,
    action: config.action,
    groups,
    fields: config.fields.slice(0, 100).map((field) => {
      const group = field.group && groupIds.has(field.group) ? field.group : DEFAULT_GROUP;
      const options = normalizeOptions(field);
      return {
        path: field.key,
        label: field.label,
        group,
        control: controlForField(field),
        ...(field.hint ? { hint: field.hint } : {}),
        ...(options.length > 0 ? { options } : {}),
        ...(field.aiHelp && field.aiHelp.length > 0 ? { aiHelp: [...field.aiHelp] } : {}),
        ...(typeof field.aiWritable === "boolean" ? { aiWritable: field.aiWritable } : {}),
        ...(typeof field.secret === "boolean" ? { secret: field.secret } : {}),
        ...(typeof field.readOnly === "boolean" ? { readOnly: field.readOnly } : {}),
      };
    }),
    documents: config.documents.slice(0, 30).map((document) => ({
      fieldKey: document.fieldKey,
      label: document.label,
      group:
        document.group && groupIds.has(document.group) ? document.group : DEFAULT_DOCUMENT_GROUP,
      ...(document.hint ? { hint: document.hint } : {}),
      ...(typeof document.aiRead === "boolean" ? { aiRead: document.aiRead } : {}),
    })),
    ...(typeof config.aiHelp === "boolean" ? { aiHelp: config.aiHelp } : {}),
  };
}

export type DocumentPolicy = Record<
  string,
  { required: boolean; format: readonly string[]; maxBytes: number }
>;

export function buildDocumentPolicy(documents: readonly AppDocumentConfig[]): DocumentPolicy {
  return Object.fromEntries(
    documents.slice(0, 30).map((document) => [
      document.fieldKey,
      {
        required: document.required,
        format: [...document.format],
        maxBytes: document.maxBytes,
      },
    ]),
  );
}

export function buildAppMetadata(input: {
  view: AppView;
  skillUri: string;
  openerTool: string;
  resourceUri: string;
  operations?: McpAppMetadata["operations"];
  appTools?: readonly string[];
}): McpAppMetadata {
  return {
    schemaVersion: 1,
    view: input.view,
    skillUri: input.skillUri,
    openerTool: input.openerTool,
    resourceUri: input.resourceUri,
    operations: input.operations ?? {},
    ...(input.appTools && input.appTools.length > 0
      ? { appTools: input.appTools.slice(0, 20) }
      : {}),
  };
}

function fieldSchema(field: AppFieldConfig): z.ZodType {
  let schema: z.ZodType =
    field.type === "select" && field.options && field.options.length > 0
      ? z.enum(
          normalizeOptions(field)
            .map((option) => option.value)
            .slice(0, 50) as [string, ...string[]],
        )
      : field.type === "date"
        ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
        : field.type === "email"
          ? z.email()
          : z.string();
  if (field.pattern) {
    schema = z.string().regex(new RegExp(`^(?:${field.pattern})$`));
  }
  const maxLength = field.maxLength;
  if (maxLength) {
    schema = schema.refine(
      (value) => typeof value !== "string" || value.length <= maxLength,
      `Maksimum ${String(maxLength)} karakter`,
    );
  }
  return field.required ? schema : schema.optional();
}

/**
 * Generate an explicit `payload` object from the institution `fields` config.
 * A `z.record` is intentionally avoided: the platform form reader needs named
 * JSON-Schema properties to build controls and report missing required fields.
 */
export function buildPayloadSchema(fields: readonly AppFieldConfig[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const field of fields.slice(0, 100)) {
    if (!/^[a-z][a-z0-9_]*$/i.test(field.key)) continue;
    shape[field.key] = fieldSchema(field);
  }
  return z.object(shape);
}

export function buildFormMetadataForTool(config: AppFormConfig): Record<string, unknown> {
  return { [FORM_META]: buildFormMetadata(config) };
}
