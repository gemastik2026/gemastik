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
  }],
  agentKnowledge: [],
  scenarios: [{
    id: ids.scenario,
    name: "Permintaan informasi",
    input: "Bagaimana cara mengajukan permintaan informasi?",
    required: true,
    assertions: {
      citationRequired: true,
      expectedSkillId: ids.skill,
      allowedToolIds: [ids.tool],
      deniedToolIds: [],
      expectedStatus: "passed",
    },
  }],
};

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
