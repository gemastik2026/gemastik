import { z } from "zod";

export const FORM_META = "gov.gemastik/form";
export const MCP_APP_META = "gov.gemastik/mcpApp";
export const FORM_UI_RESOURCE_META = "gov.gemastik/formUiResource";
export const DOCUMENT_POLICY_META = "gov.gemastik/documentPolicy";

export const APP_VIEWS = ["form", "status"] as const;
export type AppView = (typeof APP_VIEWS)[number];

export type FormControl =
  "text" | "textarea" | "select" | "email" | "tel" | "number" | "date" | "checkbox";

export type FormAiAction = "draft" | "formalize" | "shorten" | "explain";

export type AppFieldOption =
  | string
  | {
      value: string;
      label?: string | undefined;
    };

export type AppFieldConfig = {
  key: string;
  label: string;
  type: string;
  required: boolean;
  pattern?: string | undefined;
  options?: readonly AppFieldOption[] | undefined;
  optionLabels?: Readonly<Record<string, string>> | undefined;
  group?: string | undefined;
  hint?: string | undefined;
  control?: FormControl | undefined;
  aiHelp?: readonly FormAiAction[] | undefined;
  aiWritable?: boolean | undefined;
  secret?: boolean | undefined;
  readOnly?: boolean | undefined;
  maxLength?: number | undefined;
};

export type AppDocumentConfig = {
  fieldKey: string;
  label: string;
  required: boolean;

  format: readonly string[];
  maxBytes: number;
  group?: string | undefined;
  hint?: string | undefined;
  aiRead?: boolean | undefined;
};

export type AppGroupConfig = {
  id: string;
  label: string;
  description?: string | undefined;
};

export type AppFormConfig = {
  serviceName: string;
  action: string;
  fields: readonly AppFieldConfig[];
  documents: readonly AppDocumentConfig[];
  groups?: readonly AppGroupConfig[] | undefined;
  aiHelp?: boolean | undefined;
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
    hint?: string | undefined;
    options?: Array<{ value: string; label: string }> | undefined;
    aiHelp?: FormAiAction[] | undefined;
    aiWritable?: boolean | undefined;
    secret?: boolean | undefined;
    readOnly?: boolean | undefined;
  }>;
  documents: Array<{
    fieldKey: string;
    label: string;
    group: string;
    hint?: string | undefined;
    aiRead?: boolean | undefined;
  }>;
  aiHelp?: boolean | undefined;
};

export type McpAppMetadata = {
  schemaVersion: 1;
  view: AppView;
  skillUri: string;
  openerTool: string;
  resourceUri: string;
  operations: {
    validate?: string | undefined;
    submit?: string | undefined;
    reconcile?: string | undefined;
    status?: string | undefined;
  };

  appTools?: string[] | undefined;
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
      value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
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
  operations?: McpAppMetadata["operations"] | undefined;
  appTools?: readonly string[] | undefined;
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
  const options = normalizeOptions(field)
    .map((option) => option.value)
    .slice(0, 50);
  const firstOption = options[0];
  let schema: z.ZodType =
    field.type === "select" && firstOption !== undefined
      ? z.enum([firstOption, ...options.slice(1)])
      : field.type === "date"
        ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
        : field.type === "email"
          ? z.email()
          : z.string();
  if (field.pattern) {
    const supportedPatterns: Readonly<Record<string, RegExp>> = {
      "^[0-9]{16}$": /^(?:[0-9]{16})$/,
      "^\\d{16}$": /^(?:\d{16})$/,
    };
    const pattern = supportedPatterns[field.pattern];
    if (!pattern) throw new Error("POLA_FIELD_TIDAK_DIDUKUNG");
    schema = z.string().regex(pattern);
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

const formMetadataSchema: z.ZodType<FormMetadata> = z.object({
  schemaVersion: z.literal(1),
  serviceName: z.string(),
  action: z.string(),
  groups: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      description: z.string().optional(),
    }),
  ),
  fields: z.array(
    z.object({
      path: z.string(),
      label: z.string(),
      group: z.string(),
      control: z.enum(["text", "textarea", "select", "email", "tel", "number", "date", "checkbox"]),
      hint: z.string().optional(),
      options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
      aiHelp: z.array(z.enum(["draft", "formalize", "shorten", "explain"])).optional(),
      aiWritable: z.boolean().optional(),
      secret: z.boolean().optional(),
      readOnly: z.boolean().optional(),
    }),
  ),
  documents: z.array(
    z.object({
      fieldKey: z.string(),
      label: z.string(),
      group: z.string(),
      hint: z.string().optional(),
      aiRead: z.boolean().optional(),
    }),
  ),
  aiHelp: z.boolean().optional(),
});

export function parseFormMetadata(value: unknown): FormMetadata {
  return formMetadataSchema.parse(value);
}
