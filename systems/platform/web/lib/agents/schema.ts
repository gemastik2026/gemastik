import { z } from "zod";
import { operationAccessPolicySchema, runtimeResourceDeclarationSchema } from "@/lib/runtime/access-policy";
import { validateDocumentPolicy } from "@/lib/mcp/document-policy";

const id = z.uuid();
const fieldType = z.enum(["text", "textarea", "email", "phone", "date", "number", "select", "boolean"]);
const scopedSource = z.object({ sourceId: id, required: z.boolean() });
const scopedTool = z.object({
  toolId: id,
  required: z.boolean(),
  mutation: z.boolean(),
  requiresConfirmation: z.boolean(),
}).superRefine((tool, context) => {
  if (tool.mutation && !tool.requiresConfirmation) {
    context.addIssue({ code: "custom", path: ["requiresConfirmation"], message: "Tool yang melakukan perubahan wajib memerlukan konfirmasi." });
  }
});

export const skillFieldDraftSchema = z.object({
  id,
  fieldKey: z.string().trim().regex(/^[a-z][a-z0-9_]*$/).max(120),
  label: z.string().trim().min(1).max(200),
  fieldType,
  required: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
  validation: z.object({
    minLength: z.number().int().min(0).max(8_000).optional(),
    maxLength: z.number().int().min(1).max(8_000).optional(),
    pattern: z.string().max(500).optional(),
    options: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  }).superRefine((validation, context) => {
    if (validation.minLength && validation.maxLength && validation.minLength > validation.maxLength) {
      context.addIssue({ code: "custom", path: ["maxLength"], message: "Panjang maksimum harus lebih besar dari minimum." });
    }
  }),
});

export const skillDraftSchema = z.object({
  id,
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1_000),
  instructions: z.string().trim().max(6_000),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
  fields: z.array(skillFieldDraftSchema).max(100),
  knowledge: z.array(scopedSource).max(100),
  tools: z.array(scopedTool).max(100),
  intentExamples: z.array(z.string().max(500)).max(50).optional(),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  humanHandoff: z.object({ enabled: z.boolean(), reason: z.string().max(500) }).optional(),
  packageRevisionId: z.string().uuid(),
}).superRefine((skill, context) => {
  const fieldKeys = new Set<string>();
  skill.fields.forEach((field, index) => {
    if (fieldKeys.has(field.fieldKey)) context.addIssue({ code: "custom", path: ["fields", index, "fieldKey"], message: "Kunci field harus unik pada setiap keahlian." });
    fieldKeys.add(field.fieldKey);
  });
  const sources = new Set<string>();
  skill.knowledge.forEach((item, index) => {
    if (sources.has(item.sourceId)) context.addIssue({ code: "custom", path: ["knowledge", index, "sourceId"], message: "Sumber pengetahuan tidak boleh dipetakan dua kali." });
    sources.add(item.sourceId);
  });
  const tools = new Set<string>();
  skill.tools.forEach((item, index) => {
    if (tools.has(item.toolId)) context.addIssue({ code: "custom", path: ["tools", index, "toolId"], message: "Tool tidak boleh dipetakan dua kali." });
    tools.add(item.toolId);
  });
});

const uploadModeSchema = z.enum(["disabled", "adapter_direct", "platform_staging"]);

const documentRequirementSchema = z.object({
  fieldKey: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  required: z.boolean(),
  minFiles: z.number().int().min(0),
  maxFiles: z.number().int().min(0),
  allowedMimeTypes: z.array(z.string()).max(50),
  maxBytesPerFile: z.number().int().min(0),
  maxTotalBytes: z.number().int().min(0),
  uploadMode: z.enum(["direct", "upload_intent", "opaque_reference"]),
  adapterPolicyRef: z.string().nullable(),
});

const operationDocumentPolicySchema = z.object({
  operation: z.string().min(1).max(120),
  documentFields: z.array(documentRequirementSchema).max(50),
}).superRefine((policy, context) => {
  const keys = new Set<string>();
  policy.documentFields.forEach((field, index) => {
    if (keys.has(field.fieldKey)) {
      context.addIssue({ code: "custom", path: ["documentFields", index, "fieldKey"], message: "Kunci field dokumen harus unik." });
    }
    keys.add(field.fieldKey);
  });
  const validation = validateDocumentPolicy(policy);
  if (!validation.valid) {
    for (const err of validation.errors) {
      context.addIssue({ code: "custom", message: err });
    }
  }
});

const runtimeSchema = z.object({
  accessPolicies: z.array(operationAccessPolicySchema).max(200),
  resources: z.array(runtimeResourceDeclarationSchema).max(500),
  documentPolicy: z.object({
    uploadMode: uploadModeSchema,
    maxBytes: z.number().int().min(0).max(1_073_741_824),
    mimeTypes: z.array(z.string().max(100)).max(50),
  }),
  documentPolicies: z.array(operationDocumentPolicySchema).max(200).default([]),
}).superRefine((runtime, context) => {
  const ops = new Set<string>();
  runtime.accessPolicies.forEach((policy, index) => {
    if (ops.has(policy.operation)) {
      context.addIssue({
        code: "custom",
        path: ["accessPolicies", index, "operation"],
        message: "Operation akses harus unik.",
      });
    }
    ops.add(policy.operation);
  });
});

export const agentDraftSchema = z.object({
  id,
  institutionId: id,
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1_000),
  instructions: z.string().trim().max(8_000),
  fallbackMessage: z.string().trim().min(1).max(2_000),
  lockVersion: z.number().int().positive(),
  skills: z.array(skillDraftSchema).min(1).max(50),
  agentKnowledge: z.array(scopedSource).max(100),
  runtime: runtimeSchema.optional(),
  scenarios: z.array(z.object({
    id,
    name: z.string().trim().min(1).max(200),
    input: z.string().trim().min(1).max(8_000),
    required: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
    assertions: z.object({
      citationRequired: z.boolean(),
      expectedSkillId: id.optional(),
      allowedToolIds: z.array(id).max(100),
      deniedToolIds: z.array(id).max(100),
      expectedStatus: z.enum(["passed", "failed"]),
    }).superRefine((assertions, context) => {
      const allowed = new Set(assertions.allowedToolIds);
      if (assertions.allowedToolIds.length !== allowed.size) context.addIssue({ code: "custom", path: ["allowedToolIds"], message: "Tool yang diizinkan harus unik." });
      if (assertions.deniedToolIds.some((toolId) => allowed.has(toolId))) context.addIssue({ code: "custom", path: ["deniedToolIds"], message: "Tool tidak boleh sekaligus diizinkan dan ditolak." });
    }),
  })).max(100),
}).superRefine((draft, context) => {
  const sourceIds = new Set<string>();
  draft.agentKnowledge.forEach((item, index) => {
    if (sourceIds.has(item.sourceId)) context.addIssue({ code: "custom", path: ["agentKnowledge", index, "sourceId"], message: "Sumber pengetahuan agent harus unik." });
    sourceIds.add(item.sourceId);
  });
});

export const agentLiveConfigSchema = z.object({
  id,
  institutionId: id,
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1_000),
  instructions: z.string().trim().max(8_000),
  fallbackMessage: z.string().trim().min(1).max(2_000),
  lockVersion: z.number().int().positive(),
  scenarios: z.array(z.object({
    id,
    name: z.string().trim().min(1).max(200),
    input: z.string().trim().min(1).max(8_000),
    required: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
    assertions: z.object({
      citationRequired: z.boolean(),
      expectedSkillId: id.optional(),
      allowedToolIds: z.array(id).max(100),
      deniedToolIds: z.array(id).max(100),
      expectedStatus: z.enum(["passed", "failed"]),
    }).superRefine((assertions, context) => {
      const allowed = new Set(assertions.allowedToolIds);
      if (assertions.allowedToolIds.length !== allowed.size) context.addIssue({ code: "custom", path: ["allowedToolIds"], message: "Tool yang diizinkan harus unik." });
      if (assertions.deniedToolIds.some((toolId) => allowed.has(toolId))) context.addIssue({ code: "custom", path: ["deniedToolIds"], message: "Tool tidak boleh sekaligus diizinkan dan ditolak." });
    }),
  })).max(100),
});
