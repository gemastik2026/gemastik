import { z } from "zod";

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

export const agentDraftSchema = z.object({
  id,
  institutionId: id,
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1_000),
  instructions: z.string().trim().max(8_000),
  fallbackMessage: z.string().trim().min(1).max(2_000),
  lockVersion: z.number().int().positive(),
  skills: z.array(skillDraftSchema).min(1).max(50),
  agentKnowledge: z.array(scopedSource).max(100),
  scenarios: z.array(z.object({
    id,
    name: z.string().trim().min(1).max(200),
    input: z.string().trim().min(1).max(8_000),
    required: z.boolean(),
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
