import type { OperationAccessPolicy, RuntimeResourceDeclaration, AccessMode, DataClassification } from "@/lib/runtime/access-policy";
import type { AgentDraft, AgentVersionSnapshot, AgentVersionSnapshotV2, AgentVersionSnapshotV3, AgentVersionSnapshotV4, AgentVersionSnapshotV5, NormalizedAgentDraft, NormalizedSkillDraft, OperationDocumentPolicy } from "./types";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { z } from "zod";

const VALID_ACCESS_MODES: ReadonlySet<string> = new Set([
  "public",
  "case_token",
  "identity_verification",
  "authenticated",
  "staff_handoff",
]);

function sanitizeAccessMode(mode: string): AccessMode {
  return VALID_ACCESS_MODES.has(mode) ? (mode as AccessMode) : "staff_handoff";
}

function deriveResources(draft: AgentDraft): RuntimeResourceDeclaration[] {
  const resources: RuntimeResourceDeclaration[] = [];
  const seen = new Set<string>();

  for (const skill of draft.skills) {
    for (const k of skill.knowledge) {
      const key = `knowledge:${k.sourceId}`;
      if (!seen.has(key)) {
        seen.add(key);
        resources.push({ kind: "knowledge", objectId: k.sourceId, required: k.required });
      }
    }
    for (const t of skill.tools) {
      const key = `tool:${t.toolId}`;
      if (!seen.has(key)) {
        seen.add(key);
        resources.push({ kind: "tool", objectId: t.toolId, required: t.required });
      }
    }
  }

  for (const scenario of draft.scenarios) {
    const key = `scenario:${scenario.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      resources.push({ kind: "scenario", objectId: scenario.id, required: scenario.required });
    }
  }

  return resources;
}

function normalizeSkill(skill: AgentDraft["skills"][number]): NormalizedSkillDraft {
  return {
    ...skill,
    intentExamples: skill.intentExamples ?? [],
    outputSchema: skill.outputSchema ?? {},
    humanHandoff: skill.humanHandoff ?? { enabled: true, reason: "" },
  };
}

function normalizePolicies(policies: OperationAccessPolicy[]): OperationAccessPolicy[] {
  return policies.map((p) => ({
    ...p,
    mode: sanitizeAccessMode(p.mode),
  }));
}

export function normalizeAgentDraft(input: AgentDraft): NormalizedAgentDraft {
  const explicitResources = input.runtime?.resources;
  const resources = explicitResources && explicitResources.length > 0
    ? explicitResources
    : deriveResources(input);

  return {
    id: input.id,
    institutionId: input.institutionId,
    name: input.name,
    description: input.description,
    instructions: input.instructions,
    fallbackMessage: input.fallbackMessage,
    lockVersion: input.lockVersion,
    skills: input.skills.map(normalizeSkill),
    agentKnowledge: input.agentKnowledge,
    scenarios: input.scenarios,
    runtime: {
      accessPolicies: normalizePolicies(input.runtime?.accessPolicies ?? []),
      resources,
      documentPolicy: input.runtime?.documentPolicy ?? {
        uploadMode: "disabled",
        maxBytes: 0,
        mimeTypes: [],
      },
    },
  };
}

const snapshotSourceSchema = z.object({
  sourceId: z.string(),
  required: z.boolean(),
});

const snapshotToolSchema = z.object({
  toolId: z.string(),
  required: z.boolean(),
  mutation: z.boolean(),
  requiresConfirmation: z.boolean(),
});

const snapshotFieldSchema = z.object({
  id: z.string(),
  fieldKey: z.string(),
  label: z.string(),
  fieldType: z.enum(["text", "textarea", "email", "phone", "date", "number", "select", "boolean"]),
  required: z.boolean(),
  sortOrder: z.number(),
  validation: z.object({
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    pattern: z.string().optional(),
    options: z.array(z.string()).optional(),
  }),
});

const snapshotSkillSchemaV1 = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  active: z.boolean(),
  sortOrder: z.number(),
  fields: z.array(snapshotFieldSchema),
  knowledge: z.array(snapshotSourceSchema),
  tools: z.array(snapshotToolSchema),
});

const snapshotSkillSchemaV2 = snapshotSkillSchemaV1.extend({
  intentExamples: z.array(z.string()),
  outputSchema: z.record(z.string(), z.unknown()),
  humanHandoff: z.object({ enabled: z.boolean(), reason: z.string() }),
});

const snapshotScenarioSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.string(),
  required: z.boolean(),
  assertions: z.object({
    citationRequired: z.boolean(),
    expectedSkillId: z.string().optional(),
    allowedToolIds: z.array(z.string()),
    deniedToolIds: z.array(z.string()),
    expectedStatus: z.enum(["passed", "failed"]),
  }),
});

const snapshotScenarioV3Schema = snapshotScenarioSchema.extend({
  sortOrder: z.number(),
});

const snapshotDocumentRequirementSchema = z.object({
  fieldKey: z.string(),
  label: z.string(),
  required: z.boolean(),
  minFiles: z.number(),
  maxFiles: z.number(),
  allowedMimeTypes: z.array(z.string()),
  maxBytesPerFile: z.number(),
  maxTotalBytes: z.number(),
  uploadMode: z.enum(["direct", "upload_intent", "opaque_reference"]),
  adapterPolicyRef: z.string().nullable(),
});

const snapshotOperationDocumentPolicySchema = z.object({
  operation: z.string(),
  documentFields: z.array(snapshotDocumentRequirementSchema),
});

const snapshotRuntimeSchema = z.object({
  accessPolicies: z.array(z.object({
    operation: z.string(),
    mode: z.enum(["public", "case_token", "identity_verification", "authenticated", "staff_handoff"]),
    lookupKeys: z.array(z.string()),
    fieldSensitivity: z.record(z.string(), z.enum(["public", "personal", "sensitive"])),
    publicProjection: z.array(z.string()),
    documentVisibility: z.enum(["none", "adapter_explicit"]),
    consentPurpose: z.string().nullable(),
    adapterPolicyRef: z.string().nullable(),
    fallback: z.enum(["deny", "staff_handoff"]),
  })),
  resources: z.array(z.object({
    kind: z.enum(["knowledge", "tool", "scenario"]),
    objectId: z.string(),
    required: z.boolean(),
  })),
  documentPolicy: z.object({
    uploadMode: z.enum(["disabled", "adapter_direct", "platform_staging"]),
    maxBytes: z.number(),
    mimeTypes: z.array(z.string()),
  }),
});

const agentVersionSnapshotV1Schema = z.object({
  schemaVersion: z.literal(1),
  model: z.literal(GENERATION_MODEL),
  embeddingModel: z.literal("nomic-embed-text"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  fallbackMessage: z.string(),
  skills: z.array(snapshotSkillSchemaV1),
  agentKnowledge: z.array(snapshotSourceSchema),
  scenarios: z.array(snapshotScenarioSchema),
});

const agentVersionSnapshotV2Schema = z.object({
  schemaVersion: z.literal(2),
  model: z.literal(GENERATION_MODEL),
  embeddingModel: z.literal("nomic-embed-text"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  fallbackMessage: z.string(),
  skills: z.array(snapshotSkillSchemaV2),
  agentKnowledge: z.array(snapshotSourceSchema),
  scenarios: z.array(snapshotScenarioSchema),
  runtime: snapshotRuntimeSchema,
});

const agentVersionSnapshotV3Schema = z.object({
  schemaVersion: z.literal(3),
  model: z.literal(GENERATION_MODEL),
  embeddingModel: z.literal("nomic-embed-text"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  fallbackMessage: z.string(),
  skills: z.array(snapshotSkillSchemaV2),
  agentKnowledge: z.array(snapshotSourceSchema),
  scenarios: z.array(snapshotScenarioV3Schema),
  runtime: snapshotRuntimeSchema,
});

const snapshotSkillV4Schema = snapshotSkillSchemaV2.extend({
  packageRevisionId: z.string().uuid().nullable().default(null),
});

const snapshotRuntimeV5Schema = snapshotRuntimeSchema.extend({
  documentPolicies: z.array(snapshotOperationDocumentPolicySchema),
});

const agentVersionSnapshotV4Schema = z.object({
  schemaVersion: z.literal(4),
  model: z.literal(GENERATION_MODEL),
  embeddingModel: z.literal("nomic-embed-text"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  fallbackMessage: z.string(),
  skills: z.array(snapshotSkillV4Schema),
  agentKnowledge: z.array(snapshotSourceSchema),
  scenarios: z.array(snapshotScenarioV3Schema),
  runtime: snapshotRuntimeSchema,
});

const agentVersionSnapshotV5Schema = z.object({
  schemaVersion: z.literal(5),
  model: z.literal(GENERATION_MODEL),
  embeddingModel: z.literal("nomic-embed-text"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  fallbackMessage: z.string(),
  skills: z.array(snapshotSkillV4Schema),
  agentKnowledge: z.array(snapshotSourceSchema),
  scenarios: z.array(snapshotScenarioV3Schema),
  runtime: snapshotRuntimeV5Schema,
});

export const agentVersionSnapshotSchema = z.discriminatedUnion("schemaVersion", [
  agentVersionSnapshotV1Schema,
  agentVersionSnapshotV2Schema,
  agentVersionSnapshotV3Schema,
  agentVersionSnapshotV4Schema,
  agentVersionSnapshotV5Schema,
]);

export function parseAgentVersionSnapshot(value: unknown): AgentVersionSnapshot {
  const result = agentVersionSnapshotSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid agent version snapshot: ${result.error.message}`);
  }
  return result.data;
}

function toV5(snapshot: AgentVersionSnapshotV4): AgentVersionSnapshotV5 {
  return {
    ...snapshot,
    schemaVersion: 5,
    runtime: {
      ...snapshot.runtime,
      documentPolicies: [],
    },
  };
}

export function normalizeAgentVersionSnapshot(value: unknown): AgentVersionSnapshotV5 {
  const snapshot = parseAgentVersionSnapshot(value);

  if (snapshot.schemaVersion === 5) {
    return snapshot;
  }

  if (snapshot.schemaVersion === 4) {
    return toV5(snapshot);
  }

  if (snapshot.schemaVersion === 3) {
    return toV5({
      ...snapshot,
      schemaVersion: 4,
      skills: snapshot.skills.map((skill) => ({
        ...skill,
        packageRevisionId: null,
      })),
    });
  }

  if (snapshot.schemaVersion === 2) {
    const draft: AgentDraft = {
      id: snapshot.id,
      institutionId: "",
      name: snapshot.name,
      description: snapshot.description,
      instructions: snapshot.instructions,
      fallbackMessage: snapshot.fallbackMessage,
      lockVersion: 0,
      skills: snapshot.skills.map((s) => ({
        ...s,
        packageRevisionId: null,
      })),
      agentKnowledge: snapshot.agentKnowledge,
      scenarios: snapshot.scenarios.map((scenario) => ({ ...scenario, sortOrder: 1 })),
      runtime: snapshot.runtime,
    };
    const normalized = normalizeAgentDraft(draft);
    return toV5(sortSnapshotData(normalized));
  }

  const v1 = snapshot;
  const draft: AgentDraft = {
    id: v1.id,
    institutionId: "",
    name: v1.name,
    description: v1.description,
    instructions: v1.instructions,
    fallbackMessage: v1.fallbackMessage,
    lockVersion: 0,
    skills: v1.skills.map((s) => ({
      ...s,
      packageRevisionId: null,
      intentExamples: [],
      outputSchema: {},
      humanHandoff: { enabled: true, reason: "" },
    })),
    agentKnowledge: v1.agentKnowledge,
    scenarios: v1.scenarios.map((scenario) => ({ ...scenario, sortOrder: 1 })),
    runtime: {
      accessPolicies: [],
      resources: deriveResources(v1 as unknown as AgentDraft),
      documentPolicy: {
        uploadMode: "disabled",
        maxBytes: 0,
        mimeTypes: [],
      },
    },
  };

  const normalized = normalizeAgentDraft(draft);
  return toV5(sortSnapshotData(normalized));
}

export function sortSnapshotData(normalized: NormalizedAgentDraft): AgentVersionSnapshotV4 {
  return {
    schemaVersion: 4,
    model: GENERATION_MODEL,
    embeddingModel: "nomic-embed-text",
    id: normalized.id,
    name: normalized.name,
    description: normalized.description,
    instructions: normalized.instructions,
    fallbackMessage: normalized.fallbackMessage,
    skills: normalized.skills
      .toSorted((a, b) => a.sortOrder - b.sortOrder)
      .map((skill) => ({
        ...skill,
        fields: skill.fields.toSorted((a, b) => a.sortOrder - b.sortOrder),
        knowledge: skill.knowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
        tools: skill.tools.toSorted((a, b) => a.toolId.localeCompare(b.toolId)),
        intentExamples: [...skill.intentExamples].sort(),
      })),
    agentKnowledge: normalized.agentKnowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
    scenarios: normalized.scenarios.toSorted((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)),
    runtime: {
      accessPolicies: [...normalized.runtime.accessPolicies]
        .sort((a, b) => a.operation.localeCompare(b.operation))
        .map((p) => ({
          ...p,
          lookupKeys: [...p.lookupKeys].sort(),
          fieldSensitivity: Object.keys(p.fieldSensitivity).sort().reduce<Record<string, DataClassification>>((acc, key) => {
            acc[key] = p.fieldSensitivity[key];
            return acc;
          }, {}),
          publicProjection: [...p.publicProjection].sort(),
        })),
      resources: [...normalized.runtime.resources]
        .sort((a, b) => `${a.kind}:${a.objectId}`.localeCompare(`${b.kind}:${b.objectId}`)),
      documentPolicy: {
        ...normalized.runtime.documentPolicy,
        mimeTypes: [...normalized.runtime.documentPolicy.mimeTypes].sort(),
      },
    },
  };
}
