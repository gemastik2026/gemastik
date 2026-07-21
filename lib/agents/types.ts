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
};

export type TestScenarioDraft = {
  id: string;
  name: string;
  input: string;
  required: boolean;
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
};

export type AgentVersionSnapshot = Omit<AgentDraft, "lockVersion" | "institutionId"> & {
  schemaVersion: 1;
  model: "qwen3:14b";
  embeddingModel: "nomic-embed-text";
};
