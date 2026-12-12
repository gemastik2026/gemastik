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
