import type { SkillDraft, SkillFieldDraft, TestScenarioDraft } from "./types";

function freshId() {
  return crypto.randomUUID();
}

function move<T>(items: T[], from: number, to: number) {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items];
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function createField(sortOrder: number): SkillFieldDraft {
  return { id: freshId(), fieldKey: "field_baru", label: "Field baru", fieldType: "text", required: false, sortOrder, validation: {} };
}

export function createSkill(sortOrder: number): SkillDraft {
  return { id: freshId(), name: "Keahlian baru", description: "", instructions: "", active: true, sortOrder, fields: [], knowledge: [], tools: [] };
}

export function createScenario(sortOrder: number): TestScenarioDraft {
  return {
    id: freshId(), name: "Skenario baru", input: "Masukkan pertanyaan uji.", required: false, sortOrder,
    assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" },
  };
}

export function duplicateField(field: SkillFieldDraft, sortOrder: number): SkillFieldDraft {
  const id = freshId();
  const suffix = id.replaceAll("-", "").slice(0, 8);
  return {
    ...structuredClone(field),
    id,
    label: `${field.label.slice(0, 190)} (salinan)`,
    fieldKey: `${field.fieldKey.slice(0, 102)}_salinan_${suffix}`,
    sortOrder,
  };
}

export function duplicateSkill(skill: SkillDraft, sortOrder: number): SkillDraft {
  return {
    ...structuredClone(skill),
    id: freshId(),
    name: `${skill.name.slice(0, 110)} (salinan)`,
    sortOrder,
    fields: skill.fields.map((field, index) => duplicateField(field, index + 1)),
  };
}

export function duplicateScenario(scenario: TestScenarioDraft, sortOrder: number): TestScenarioDraft {
  return {
    ...structuredClone(scenario),
    id: freshId(),
    name: `${scenario.name.slice(0, 190)} (salinan)`,
    sortOrder,
  };
}

export function moveSkills(items: SkillDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function moveFields(items: SkillFieldDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function moveScenarios(items: TestScenarioDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function fieldHasConfiguration(field: SkillFieldDraft) {
  return field.fieldKey !== "field_baru"
    || field.label !== "Field baru"
    || field.fieldType !== "text"
    || field.required
    || Object.keys(field.validation).length > 0;
}

export function skillHasConfiguration(skill: SkillDraft) {
  return skill.name !== "Keahlian baru"
    || Boolean(skill.description || skill.instructions || skill.fields.length || skill.knowledge.length || skill.tools.length);
}

export function scenarioHasConfiguration(scenario: TestScenarioDraft) {
  return scenario.name !== "Skenario baru"
    || scenario.input !== "Masukkan pertanyaan uji."
    || scenario.required
    || scenario.assertions.citationRequired
    || Boolean(scenario.assertions.expectedSkillId)
    || scenario.assertions.allowedToolIds.length > 0
    || scenario.assertions.deniedToolIds.length > 0;
}
