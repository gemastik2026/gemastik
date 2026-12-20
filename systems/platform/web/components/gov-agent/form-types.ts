import { z } from "zod";

export type FormFieldDefinition = {
  path: string;
  label: string;
  group: string;
  control: "text" | "textarea" | "select" | "email" | "tel" | "number" | "date" | "checkbox";
  required: boolean;
  options: Array<{ value: string; label: string }>;
  hint: string | null;
  maxLength: number | null;
  aiHelp: Array<"draft" | "formalize" | "shorten" | "explain">;
  aiWritable: boolean;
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
  aiRead: boolean;
};

export type FormDocumentSummary = {
  attachmentId: string;
  displayName: string;
  detectedMime: string | null;
  byteSize: number;
  checksum: string;
  eligible: boolean;
};

export type FormDefinition = {
  schemaVersion: 1;
  serviceName: string;
  action: string;
  groups: FormGroupDefinition[];
  fields: FormFieldDefinition[];
  documents: FormDocumentDefinition[];
  aiHelp: boolean;
  uiResource: string | null;
};

export type FormDraftView = {
  draftId: string;
  revision: number;
  status: "active" | "submitted" | "closed" | "expired";
  operation: string;
  service: {
    skillId: string;
    revisionId: string;
    activationVersion: number;
  };
  definition: FormDefinition;
  values: Record<string, unknown>;
  documents: Partial<Record<string, FormDocumentSummary>>;
  switches: { form: boolean; aiHelp: boolean; mcpApps: boolean };
  frozen: boolean;
  updatedAt: string;
  expiresAt: string;
};

export type FormUploadState = {
  clientId: string;
  fieldKey: string;
  file: File;
  status: "pending" | "uploading" | "finalizing" | "ready" | "failed" | "cancelling";
  progress: number;
  attachmentId: string | null;
  error: string | null;
};

export type FormConflict = {
  fieldKey: string;
  localValue: string;
  serverValue: string;
};

const formFieldDefinitionSchema: z.ZodType<FormFieldDefinition> = z.object({
  path: z.string(),
  label: z.string(),
  group: z.string(),
  control: z.enum(["text", "textarea", "select", "email", "tel", "number", "date", "checkbox"]),
  required: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
  hint: z.string().nullable(),
  maxLength: z.number().nullable(),
  aiHelp: z.array(z.enum(["draft", "formalize", "shorten", "explain"])),
  aiWritable: z.boolean(),
  secret: z.boolean(),
  readOnly: z.boolean(),
});

const formGroupDefinitionSchema: z.ZodType<FormGroupDefinition> = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().nullable(),
});

const formDocumentDefinitionSchema: z.ZodType<FormDocumentDefinition> = z.object({
  fieldKey: z.string(),
  label: z.string(),
  group: z.string(),
  required: z.boolean(),
  formats: z.array(z.string()),
  maxBytes: z.number(),
  hint: z.string().nullable(),
  aiRead: z.boolean(),
});

const formDocumentSummarySchema: z.ZodType<FormDocumentSummary> = z.object({
  attachmentId: z.string(),
  displayName: z.string(),
  detectedMime: z.string().nullable(),
  byteSize: z.number(),
  checksum: z.string(),
  eligible: z.boolean(),
});

const formDefinitionSchema: z.ZodType<FormDefinition> = z.object({
  schemaVersion: z.literal(1),
  serviceName: z.string(),
  action: z.string(),
  groups: z.array(formGroupDefinitionSchema),
  fields: z.array(formFieldDefinitionSchema),
  documents: z.array(formDocumentDefinitionSchema),
  aiHelp: z.boolean(),
  uiResource: z.string().nullable(),
});

export const formDraftViewSchema: z.ZodType<FormDraftView> = z.object({
  draftId: z.string(),
  revision: z.number(),
  status: z.enum(["active", "submitted", "closed", "expired"]),
  operation: z.string(),
  service: z.object({
    skillId: z.string(),
    revisionId: z.string(),
    activationVersion: z.number(),
  }),
  definition: formDefinitionSchema,
  values: z.record(z.string(), z.unknown()),
  documents: z.record(z.string(), formDocumentSummarySchema),
  switches: z.object({ form: z.boolean(), aiHelp: z.boolean(), mcpApps: z.boolean() }),
  frozen: z.boolean(),
  updatedAt: z.string(),
  expiresAt: z.string(),
});
