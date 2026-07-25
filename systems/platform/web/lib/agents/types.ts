import type { OperationAccessPolicy, RuntimeResourceDeclaration } from "@/lib/runtime/access-policy";
import type { GenerationModel } from "@/lib/ai/types";

export type SkillFieldDraft = {
  id: string;
  fieldKey: string;
  label: string;
  fieldType: "text" | "textarea" | "email" | "phone" | "date" | "number" | "select" | "boolean";
  required: boolean;
  sortOrder: number;
  validation: { minLength?: number; maxLength?: number; pattern?: string; options?: string[] };
};

export type SkillDraft = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  active: boolean;
  sortOrder: number;
  fields: SkillFieldDraft[];
  knowledge: Array<{ sourceId: string; required: boolean }>;
  tools: Array<{ toolId: string; required: boolean; mutation: boolean; requiresConfirmation: boolean }>;
  intentExamples?: string[];
  outputSchema?: Record<string, unknown>;
  humanHandoff?: { enabled: boolean; reason: string };
  packageRevisionId: string;
};

export type TestScenarioDraft = {
  id: string;
  name: string;
  input: string;
  required: boolean;
  sortOrder: number;
  assertions: {
    citationRequired: boolean;
    expectedSkillId?: string;
    allowedToolIds: string[];
    deniedToolIds: string[];
    expectedStatus: "passed" | "failed";
  };
};

export type AgentDraft = {
  id: string;
  institutionId: string;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  lockVersion: number;
  skills: SkillDraft[];
  agentKnowledge: Array<{ sourceId: string; required: boolean }>;
  scenarios: TestScenarioDraft[];
  runtime?: {
    accessPolicies: OperationAccessPolicy[];
    resources: RuntimeResourceDeclaration[];
    documentPolicy: {
      uploadMode: "disabled" | "adapter_direct" | "platform_staging";
      maxBytes: number;
      mimeTypes: string[];
      fields?: Record<string, { required: boolean; maxBytes: number; mimeTypes: string[]; maxFiles: number }>;
    };
  };
};

export type NormalizedSkillDraft = SkillDraft & {
  intentExamples: string[];
  outputSchema: Record<string, unknown>;
  humanHandoff: { enabled: boolean; reason: string };
};

export type NormalizedAgentDraft = Omit<AgentDraft, "skills" | "runtime"> & {
  skills: NormalizedSkillDraft[];
  runtime: NonNullable<AgentDraft["runtime"]>;
};

export type LegacyTestScenarioSnapshot = Omit<TestScenarioDraft, "sortOrder">;

export type AgentVersionSnapshotV1 = Omit<AgentDraft, "lockVersion" | "institutionId" | "runtime" | "scenarios" | "skills"> & {
  schemaVersion: 1;
  model: GenerationModel;
  embeddingModel: "bge-m3";
  skills: Array<Omit<SkillDraft, "packageRevisionId">>;
  scenarios: LegacyTestScenarioSnapshot[];
};

export type AgentVersionSnapshotV2 = Omit<AgentVersionSnapshotV1, "schemaVersion" | "skills"> & {
  schemaVersion: 2;
  skills: Array<Omit<NormalizedSkillDraft, "packageRevisionId">>;
  runtime: {
    accessPolicies: OperationAccessPolicy[];
    resources: RuntimeResourceDeclaration[];
    documentPolicy: {
      uploadMode: "disabled" | "adapter_direct" | "platform_staging";
      maxBytes: number;
      mimeTypes: string[];
      fields?: Record<string, { required: boolean; maxBytes: number; mimeTypes: string[]; maxFiles: number }>;
    };
  };
};

export type AgentVersionSnapshotV3 = Omit<AgentVersionSnapshotV2, "schemaVersion" | "scenarios"> & {
  schemaVersion: 3;
  scenarios: TestScenarioDraft[];
};

export type DocumentRequirement = {
  fieldKey: string;
  label: string;
  required: boolean;
  minFiles: number;
  maxFiles: number;
  allowedMimeTypes: string[];
  maxBytesPerFile: number;
  maxTotalBytes: number;
  uploadMode: "direct" | "upload_intent" | "opaque_reference";
  adapterPolicyRef: string | null;
};

export type OperationDocumentPolicy = {
  operation: string;
  documentFields: DocumentRequirement[];
};

export type AgentVersionSnapshotV4 = Omit<AgentVersionSnapshotV3, "schemaVersion" | "skills"> & {
  schemaVersion: 4;
  skills: Array<NormalizedSkillDraft>;
};

export type AgentVersionSnapshotV5 = Omit<AgentVersionSnapshotV4, "schemaVersion" | "runtime"> & {
  schemaVersion: 5;
  runtime: AgentVersionSnapshotV4["runtime"] & {
    documentPolicies: OperationDocumentPolicy[];
  };
};

export type AgentVersionSnapshot = AgentVersionSnapshotV1 | AgentVersionSnapshotV2 | AgentVersionSnapshotV3 | AgentVersionSnapshotV4 | AgentVersionSnapshotV5;

export type AgentLiveConfig = {
  id: string;
  institutionId: string;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  lockVersion: number;
  scenarios: TestScenarioDraft[];
};
