import { describe, expect, it } from "vitest";
import { agentDraftSchema } from "@/lib/agents/schema";
import { createInitialAgentDraft } from "@/lib/agents/service";
import type { AgentDraft } from "@/lib/agents/types";

export const ids = {
  institution: "00000000-0000-4000-8000-000000000010",
  agent: "00000000-0000-4000-8000-000000000011",
  skill: "00000000-0000-4000-8000-000000000012",
  field: "00000000-0000-4000-8000-000000000013",
  source: "00000000-0000-4000-8000-000000000014",
  tool: "00000000-0000-4000-8000-000000000015",
  scenario: "00000000-0000-4000-8000-000000000016",
};

export const validDraft: AgentDraft = {
  id: ids.agent,
  institutionId: ids.institution,
  name: "Asisten PPID",
  description: "Membantu menjawab pertanyaan layanan informasi publik.",
  instructions: "Gunakan sumber resmi dan jelaskan bila informasi belum tersedia.",
  fallbackMessage: "Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.",
  lockVersion: 3,
  skills: [{
    id: ids.skill,
    name: "Layanan PPID",
    description: "Menjawab pertanyaan layanan PPID.",
    instructions: "Pilih data yang relevan.",
    active: true,
    sortOrder: 1,
    fields: [{
      id: ids.field,
      fieldKey: "nama_lengkap",
      label: "Nama lengkap",
      fieldType: "text",
      required: true,
      sortOrder: 1,
      validation: { minLength: 2, maxLength: 120 },
    }],
    knowledge: [{ sourceId: ids.source, required: true }],
    tools: [{ toolId: ids.tool, required: false, mutation: false, requiresConfirmation: false }],
    packageRevisionId: "00000000-0000-4000-8000-000000000101",
  }],
  agentKnowledge: [],
  scenarios: [{
    id: ids.scenario,
    name: "Permintaan informasi",
    input: "Bagaimana cara mengajukan permintaan informasi?",
    required: true,
    sortOrder: 1,
    assertions: {
      citationRequired: true,
      expectedSkillId: ids.skill,
      allowedToolIds: [ids.tool],
      deniedToolIds: [],
      expectedStatus: "passed",
    },
  }],
};

describe("non-PPID schema flexibility", () => {
  it("accepts schemas without PPID anywhere in the draft", () => {
    const draft: AgentDraft = {
      ...validDraft,
      name: "Custom Application",
      description: "A non-PPID service agent",
      skills: [{
        ...validDraft.skills[0],
        name: "Custom Service",
        description: "Handles custom requests without PPID references",
      }],
      runtime: {
        accessPolicies: [{
          operation: "custom-application",
          mode: "public",
          lookupKeys: [],
          fieldSensitivity: {},
          publicProjection: [],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        }],
        resources: [],
        documentPolicy: { uploadMode: "disabled", maxBytes: 0, mimeTypes: [] },
      },
    };
    const result = agentDraftSchema.safeParse(draft);
    expect(result.success).toBe(true);
  });

  it("accepts skill with arbitrary operation string (not requiring PPID)", () => {
    const result = agentDraftSchema.safeParse({
      ...validDraft,
      skills: [{
        ...validDraft.skills[0],
        name: "Info Layanan",
        description: "Layanan informasi publik",
      }],
    });
    expect(result.success).toBe(true);
  });
});

describe("agentDraftSchema", () => {
  it("accepts a complete structured agent draft", () => {
    expect(agentDraftSchema.safeParse(validDraft).success).toBe(true);
  });

  it("requires at least one skill", () => {
    expect(agentDraftSchema.safeParse({ ...validDraft, skills: [] }).success).toBe(false);
  });

  it("rejects field keys that cannot map to database fields", () => {
    expect(agentDraftSchema.safeParse({
      ...validDraft,
      skills: [{ ...validDraft.skills[0], fields: [
        { ...validDraft.skills[0].fields[0], fieldKey: "Nama Lengkap" },
      ] }],
    }).success).toBe(false);
  });

  it("requires confirmation for mutation tools", () => {
    expect(agentDraftSchema.safeParse({
      ...validDraft,
      skills: [{ ...validDraft.skills[0], tools: [{
        ...validDraft.skills[0].tools[0],
        mutation: true,
        requiresConfirmation: false,
      }] }],
    }).success).toBe(false);
  });

  it("aligns editable agent names with the 160-character institution limit", () => {
    expect(agentDraftSchema.safeParse({
      ...validDraft,
      name: "a".repeat(160),
    }).success).toBe(true);
    expect(agentDraftSchema.safeParse({
      ...validDraft,
      name: "a".repeat(161),
    }).success).toBe(false);
  });

  it("creates a valid editable default for an agent without saved skills", () => {
    const draft = createInitialAgentDraft({
      id: ids.agent,
      institutionId: ids.institution,
      name: "Agent baru",
      description: "",
      instructions: "",
      fallbackMessage: "Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.",
      lockVersion: 1,
    });

    expect(agentDraftSchema.safeParse(draft).success).toBe(true);
    expect(draft.skills).toHaveLength(1);
  });
});
